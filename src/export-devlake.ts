// Copies Yamazumi's per-call ledger and attribution into the DevLake MySQL database so
// that cost can be joined with DevLake's own pull_requests, cicd and DORA tables, and
// shown in its Grafana. Tables are prefixed yz_ and fully rewritten on every export.
//
// Transport: `docker exec -i <mysql container> mysql`, so Yamazumi stays dependency-free.
import type { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

type Price = { input: number; cache_read: number; cache_write: number; output: number };

const DDL = `
CREATE TABLE IF NOT EXISTS yz_calls (
  tool VARCHAR(32) NOT NULL, call_id VARCHAR(191) NOT NULL,
  session_id VARCHAR(191) NOT NULL, agent_id VARCHAR(191), ts DATETIME(3) NOT NULL,
  model VARCHAR(128), cwd TEXT, branch VARCHAR(255), source VARCHAR(16) NOT NULL,
  query_source VARCHAR(64),
  input_tokens BIGINT NOT NULL, cache_read_tokens BIGINT NOT NULL, cache_write_tokens BIGINT NOT NULL,
  output_tokens BIGINT NOT NULL, reasoning_tokens BIGINT NOT NULL,
  api_cost_usd DOUBLE, agent_cost_usd DOUBLE,
  repo VARCHAR(191), pr_number INT, rule VARCHAR(32), in_scope TINYINT NOT NULL,
  PRIMARY KEY (tool, call_id), KEY (repo, pr_number), KEY (ts), KEY (rule)
);
CREATE TABLE IF NOT EXISTS yz_pr_meta (
  repo VARCHAR(191) NOT NULL, number INT NOT NULL, review_tier VARCHAR(8), executor VARCHAR(64),
  primary_issue VARCHAR(64), codex_rounds INT, PRIMARY KEY (repo, number)
);
CREATE TABLE IF NOT EXISTS yz_coord_alloc (
  tool VARCHAR(32) NOT NULL, session_id VARCHAR(191) NOT NULL, repo VARCHAR(191) NOT NULL, pr_number INT NOT NULL,
  share DOUBLE NOT NULL, PRIMARY KEY (tool, session_id, pr_number), KEY (repo, pr_number)
);
CREATE TABLE IF NOT EXISTS yz_pr_events (
  repo VARCHAR(191) NOT NULL, number INT NOT NULL, kind VARCHAR(64) NOT NULL, at DATETIME NOT NULL, detail VARCHAR(64),
  PRIMARY KEY (repo, number, kind, at)
);
ALTER TABLE yz_calls MODIFY source VARCHAR(16) NOT NULL, MODIFY branch TEXT;
DELETE FROM yz_calls; DELETE FROM yz_pr_meta; DELETE FROM yz_coord_alloc; DELETE FROM yz_pr_events;
`;

const q = (v: unknown): string => {
  if (v == null) return "NULL";
  if (typeof v === "number" || typeof v === "bigint") return Number.isFinite(Number(v)) ? String(v) : "NULL";
  return "'" + String(v).replace(/\\/g, "\\\\").replace(/'/g, "''") + "'";
};

export async function exportDevlake(db: DatabaseSync, repo: string, pricesPath: string, envPath: string, container = "yamazumi-mysql-1") {
  const env = Object.fromEntries(
    readFileSync(envPath, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  const prices: Record<string, Price> = JSON.parse(readFileSync(pricesPath, "utf8")).models;
  const keys = Object.keys(prices).sort((a, b) => b.length - a.length);
  const priceOf = (m: string | null) => (m ? prices[keys.find((k) => m.includes(k)) ?? ""] : undefined);
  const scopeName = repo.split("/")[1].toLowerCase();

  const hasAttr = db.prepare("SELECT 1 FROM sqlite_master WHERE name='call_attr'").get();
  const rows = db.prepare(`
    SELECT c.*, ${hasAttr ? "a.pr_number, a.rule" : "NULL AS pr_number, NULL AS rule"},
      coalesce(c.cwd, (SELECT l.cwd FROM llm_calls l WHERE l.tool = c.tool AND l.session_id = c.session_id AND l.cwd IS NOT NULL LIMIT 1),
               (SELECT s.start_cwd FROM sessions s WHERE s.tool = c.tool AND s.session_id = c.session_id)) AS cwd_any
    FROM llm_calls c ${hasAttr ? "LEFT JOIN call_attr a USING(tool, call_id)" : ""}`).iterate() as Iterable<any>;

  const mysql = spawn("docker", ["exec", "-i", container, "mysql", "-umerico", `-p${env.MYSQL_PASSWORD}`, "lake"], { stdio: ["pipe", "inherit", "pipe"] });
  let stderr = "";
  mysql.stderr.on("data", (d) => { const t = String(d); if (!t.includes("Using a password")) stderr += t; });
  let closed = false;
  mysql.stdin.on("error", () => { closed = true; }); // mysql exits on the first SQL error; reported below
  const exited = new Promise<number>((res) => mysql.on("close", (code) => { closed = true; res(code ?? 1); }));
  const write = (sql: string) => new Promise<void>((res) => {
    if (closed) return res();
    if (mysql.stdin.write(sql)) res();
    else { mysql.stdin.once("drain", res); exited.then(() => res()); }
  });

  await write(DDL);
  let batch: string[] = [], total = 0;
  const flush = async () => {
    if (!batch.length) return;
    await write(`INSERT INTO yz_calls VALUES ${batch.join(",")};\n`);
    total += batch.length; batch = [];
  };
  for (const r of rows) {
    const p = priceOf(r.model);
    const api = p
      ? (r.input_tokens * p.input + r.cache_read_tokens * p.cache_read + r.cache_write_tokens * p.cache_write + r.output_tokens * p.output) / 1e6 // reasoning is a subset of output for both providers
      : null;
    const cwd: string | null = r.cwd_any;
    const inScope = r.pr_number != null || (cwd ?? "").toLowerCase().includes(scopeName) ? 1 : 0;
    const ts = String(r.ts).replace("T", " ").replace("Z", "").slice(0, 23);
    batch.push(`(${[r.tool, r.call_id, r.session_id, r.agent_id, ts, r.model, cwd, r.branch, r.source, r.query_source,
      r.input_tokens, r.cache_read_tokens, r.cache_write_tokens, r.output_tokens, r.reasoning_tokens,
      api, r.cost_usd, r.pr_number != null ? repo : null, r.pr_number, r.rule, inScope].map(q).join(",")})`);
    if (batch.length >= 2000) await flush();
  }
  await flush();
  const prs = db.prepare("SELECT number, review_tier, executor, primary_issue, codex_rounds FROM prs WHERE repo = ?").all(repo) as any[];
  for (let i = 0; i < prs.length; i += 2000) {
    await write(`INSERT INTO yz_pr_meta VALUES ${prs.slice(i, i + 2000).map((p) => `(${[repo, p.number, p.review_tier, p.executor, p.primary_issue, p.codex_rounds].map(q).join(",")})`).join(",")};\n`);
  }
  const evs = db.prepare("SELECT repo, number, kind, at, detail FROM pr_events WHERE repo = ?").all(repo) as any[];
  for (let i = 0; i < evs.length; i += 2000) {
    await write(`INSERT INTO yz_pr_events VALUES ${evs.slice(i, i + 2000).map((e) => `(${[e.repo, e.number, e.kind, String(e.at).replace("T", " ").replace("Z", "").slice(0, 19), e.detail].map(q).join(",")})`).join(",")};\n`);
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='coord_alloc'").get()) {
    const alloc = db.prepare("SELECT tool, session_id, pr_number, share FROM coord_alloc").all() as any[];
    for (let i = 0; i < alloc.length; i += 2000) {
      await write(`INSERT INTO yz_coord_alloc VALUES ${alloc.slice(i, i + 2000).map((a) => `(${[a.tool, a.session_id, repo, a.pr_number, a.share].map(q).join(",")})`).join(",")};\n`);
    }
  }
  await write(readFileSync(new URL("../deploy/sql/yamazumi-views.sql", import.meta.url), "utf8"));
  if (!closed) mysql.stdin.end();
  const code = await exited;
  if (code !== 0) throw new Error(`mysql exited ${code}: ${stderr.trim()}`);
  console.error(`[devlake] exported ${total} calls and ${prs.length} PR rows`);
}
