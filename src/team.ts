// Team mode: each member's machine pushes usage metadata to a self-hosted hub.
//
// Payload (metadata only, never prompts, message text, tool output or file contents):
//   calls       llm_calls rows: ids, timestamps, model, cwd, branch, token counts, cost
//   sessions    session ids, parent session, start cwd/branch
//   evidence    PR numbers a session linked or mentioned (counts only)
//   dispatches  orchestrator dispatch windows and PR/issue refs (task titles dropped)
//
// The hub stores everything in the same schema as local mode, adds the member and
// machine to each call, and runs attribution/reporting over the whole team.
import type { DatabaseSync } from "node:sqlite";
import { createServer, type IncomingMessage } from "node:http";
import { uiHtml, withSource } from "./ui.ts";
import type { ChangeRow } from "./export-changes.ts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { hostname } from "node:os";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";

const CALL_COLS = ["tool", "call_id", "session_id", "agent_id", "ts", "model", "cwd", "branch", "input_tokens",
  "cache_read_tokens", "cache_write_tokens", "output_tokens", "reasoning_tokens", "raw_lines", "source",
  "request_id", "cost_usd", "query_source"] as const;
const SESSION_COLS = ["tool", "session_id", "parent_session_id", "originator", "start_cwd", "start_branch"] as const;
const EVIDENCE_COLS = ["tool", "session_id", "repo", "pr_number", "kind", "hits"] as const;
const DISPATCH_COLS = ["dispatch_id", "run_id", "task_id", "role", "tool", "session_id", "j0", "j1", "worktree",
  "pr_refs", "issue_refs", "status"] as const;

const MAX_BODY = 64 * 1024 * 1024;

type Payload = { version: 1; machine: string; calls: any[][]; sessions: any[][]; evidence: any[][]; dispatches: any[][] };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// ---------------------------------------------------------------- agent (member side)

export function buildPayload(db: DatabaseSync, sinceIso: string, machine = hostname()): Payload {
  const calls = db.prepare(`SELECT ${CALL_COLS.join(",")} FROM llm_calls WHERE ts >= ?`).all(sinceIso) as any[];
  const sids = new Set(calls.map((c) => `${c.tool}\u0000${c.session_id}`));
  const keep = (r: any) => sids.has(`${r.tool}\u0000${r.session_id}`);
  const sessions = (db.prepare(`SELECT ${SESSION_COLS.join(",")} FROM sessions`).all() as any[]).filter(keep);
  const evidence = (db.prepare(`SELECT ${EVIDENCE_COLS.join(",")} FROM session_pr_evidence`).all() as any[]).filter(keep);
  const hasDispatch = db.prepare("SELECT 1 FROM sqlite_master WHERE name='orca_dispatch'").get();
  const sinceJd = Date.parse(sinceIso) / 86400000 + 2440587.5;
  const dispatches = hasDispatch
    ? (db.prepare(`SELECT ${DISPATCH_COLS.join(",")} FROM orca_dispatch WHERE j1 >= ?`).all(sinceJd) as any[])
    : [];
  const rows = (list: any[], cols: readonly string[]) => list.map((r) => cols.map((c) => r[c] ?? null));
  return {
    version: 1, machine,
    calls: rows(calls, CALL_COLS), sessions: rows(sessions, SESSION_COLS),
    evidence: rows(evidence, EVIDENCE_COLS), dispatches: rows(dispatches, DISPATCH_COLS),
  };
}

export async function pushToHub(db: DatabaseSync, hub: string, token: string, days: number, log = console.error) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const payload = buildPayload(db, since);
  const body = gzipSync(JSON.stringify(payload));
  const res = await fetch(new URL("/v1/push", hub), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-encoding": "gzip" },
    body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`hub responded ${res.status}: ${text.slice(0, 300)}`);
  log(`[agent] pushed ${payload.calls.length} calls, ${payload.sessions.length} sessions since ${since.slice(0, 10)} (${(body.length / 1024).toFixed(0)} KiB) → ${text}`);
}

export type AgentConfig = { hub: string; token: string };

export function saveAgentConfig(path: string, cfg: AgentConfig) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function loadAgentConfig(path: string): AgentConfig {
  return JSON.parse(readFileSync(path, "utf8"));
}

// ---------------------------------------------------------------- hub (team side)

type Members = Record<string, string>; // sha256(token) -> member name

export function addMember(membersPath: string, name: string): string {
  const members: Members = existsSync(membersPath) ? JSON.parse(readFileSync(membersPath, "utf8")) : {};
  const token = `yz_${randomBytes(24).toString("base64url")}`;
  members[sha256(token)] = name;
  mkdirSync(dirname(membersPath), { recursive: true });
  writeFileSync(membersPath, JSON.stringify(members, null, 2) + "\n", { mode: 0o600 });
  return token;
}

// Bearer for the push agent; Basic (any user name, the token as password) so a browser can
// open the team reports.
function memberFor(members: Members, header: string | undefined): string | null {
  let token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (header?.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    token = decoded.slice(decoded.indexOf(":") + 1);
  }
  if (!token) return null;
  const digest = Buffer.from(sha256(token), "hex");
  for (const [hash, name] of Object.entries(members)) {
    const h = Buffer.from(hash, "hex");
    if (h.length === digest.length && timingSafeEqual(h, digest)) return name;
  }
  return null;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("payload too large"), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks);
  return req.headers["content-encoding"] === "gzip" ? gunzipSync(raw, { maxOutputLength: MAX_BODY * 4 }) : raw;
}

export function ingest(db: DatabaseSync, member: string, p: Payload): { calls: number } {
  if (p?.version !== 1 || !Array.isArray(p.calls)) throw Object.assign(new Error("bad payload"), { status: 400 });
  const ph = (cols: readonly string[]) => cols.map(() => "?").join(",");
  const upCall = db.prepare(`INSERT INTO llm_calls (${CALL_COLS.join(",")}, member, machine) VALUES (${ph(CALL_COLS)},?,?)
    ON CONFLICT(tool, call_id) DO UPDATE SET ${CALL_COLS.filter((c) => c !== "tool" && c !== "call_id").map((c) => `${c}=excluded.${c}`).join(",")},
    machine=excluded.machine
    WHERE llm_calls.member IS NULL OR llm_calls.member = excluded.member`); // members cannot overwrite each other
  const upSession = db.prepare(`INSERT OR REPLACE INTO sessions (${SESSION_COLS.join(",")}, source_file) VALUES (${ph(SESSION_COLS)},?)`);
  const upEvidence = db.prepare(`INSERT INTO session_pr_evidence (${EVIDENCE_COLS.join(",")}) VALUES (${ph(EVIDENCE_COLS)})
    ON CONFLICT DO UPDATE SET hits = max(hits, excluded.hits)`);
  db.exec(`CREATE TABLE IF NOT EXISTS orca_dispatch (dispatch_id TEXT, run_id TEXT, task_id TEXT, role TEXT, tool TEXT,
    session_id TEXT, j0 REAL, j1 REAL, worktree TEXT, title TEXT, pr_refs TEXT, issue_refs TEXT, status TEXT)`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_orca_dispatch ON orca_dispatch(dispatch_id, session_id)");
  const upDispatch = db.prepare(`INSERT OR REPLACE INTO orca_dispatch (${DISPATCH_COLS.join(",")}) VALUES (${ph(DISPATCH_COLS)})`);
  const width = (r: any[], n: number) => Array.isArray(r) && r.length === n;
  db.exec("BEGIN");
  try {
    for (const r of p.calls) if (width(r, CALL_COLS.length)) upCall.run(...r, member, String(p.machine ?? "").slice(0, 128));
    for (const r of p.sessions ?? []) if (width(r, SESSION_COLS.length)) upSession.run(...r, `push:${member}`);
    for (const r of p.evidence ?? []) if (width(r, EVIDENCE_COLS.length)) upEvidence.run(...r);
    for (const r of p.dispatches ?? []) if (width(r, DISPATCH_COLS.length)) upDispatch.run(...r);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { calls: p.calls.length };
}

export function serveHub(db: DatabaseSync, membersPath: string, host: string, port: number, onIngest?: () => void,
  changes?: () => ChangeRow[]) {
  const page = uiHtml();
  const server = createServer(async (req, res) => {
    const send = (status: number, obj: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    try {
      if (req.method === "GET" && req.url === "/v1/health") return send(200, { ok: true });
      if (req.method === "GET" && (req.url === "/" || req.url === "/demo")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(page); // synthetic demo, no team data
      }
      if (req.method === "GET" && (req.url === "/app" || req.url === "/v1/changes")) {
        const members: Members = existsSync(membersPath) ? JSON.parse(readFileSync(membersPath, "utf8")) : {};
        if (!memberFor(members, req.headers.authorization)) {
          res.writeHead(401, { "www-authenticate": 'Basic realm="yamazumi", charset="UTF-8"', "content-type": "text/plain" });
          return res.end("Sign in with any user name and your member token as the password.\n");
        }
        let rows: ChangeRow[] = [];
        try { rows = changes?.() ?? []; } catch (e) { console.error("[hub]", (e as Error).message); }
        if (req.url === "/v1/changes") return send(200, { rows });
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(rows.length ? withSource(page, rows, new Date().toISOString().slice(0, 10)) : page);
      }
      if (req.method === "POST" && req.url === "/v1/push") {
        const members: Members = existsSync(membersPath) ? JSON.parse(readFileSync(membersPath, "utf8")) : {};
        const member = memberFor(members, req.headers.authorization);
        if (!member) return send(401, { error: "unknown token" });
        const payload = JSON.parse((await readBody(req)).toString("utf8"));
        const out = ingest(db, member, payload);
        onIngest?.();
        return send(200, { ok: true, member, ...out });
      }
      send(404, { error: "not found" });
    } catch (e: any) {
      send(e?.status ?? 500, { error: e?.status ? String(e.message) : "internal error" });
      if (!e?.status) console.error("[hub]", e);
    }
  });
  server.listen(port, host, () => console.error(`[hub] listening on http://${host}:${port}`));
  return server;
}
