// Snapshot report: inventory, measurement quality, attribution coverage and change economics.
import type { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";

type Price = { input: number; cache_read: number; cache_write: number; output: number };

function loadPrices(path: string): Record<string, Price> {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")).models ?? {};
}

const fmt = (x: number | null | undefined, d = 0) =>
  x == null || !Number.isFinite(x) ? "–" : x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const M = (x: number) => fmt(x / 1e6, 1) + "M";
const pct = (a: number, b: number) => (b ? fmt((100 * a) / b, 1) + "%" : "–");

function table(head: string[], rows: (string | number)[][]): string {
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

export function report(db: DatabaseSync, repo: string, from: string, to: string, pricesPath: string, scope?: string, cohortFrom?: string): string {
  // Scope calls to the repository's working directories (cwd LIKE %<scope>%).
  const like = `%${scope ?? repo.split("/")[1]}%`;
  db.exec("DROP VIEW IF EXISTS scoped_calls");
  db.exec(`CREATE TEMP VIEW scoped_calls AS SELECT * FROM llm_calls WHERE cwd LIKE '${like.replace(/'/g, "''")}'`);
  const prices = loadPrices(pricesPath);
  const priceOf = (model: string | null): Price | null => {
    if (!model) return null;
    const key = Object.keys(prices).filter((k) => model.includes(k)).sort((a, b) => b.length - a.length)[0];
    return key ? prices[key] : null;
  };
  const all = <T>(sql: string, ...p: any[]) => db.prepare(sql).all(...p) as T[];
  const out: string[] = [];
  out.push(`# Agentic engineering snapshot — ${repo}`, "", `Window: ${from} → ${to} (calls by timestamp, changes by merge date). Calls scoped to cwd LIKE ${like}.`, "");

  // 1. Inventory and measurement quality
  out.push("## 1. Inventory and measurement quality", "");
  const inv = all<any>(`SELECT tool, count(DISTINCT session_id) s, count(*) c, sum(raw_lines) rl,
      sum(input_tokens) i, sum(cache_read_tokens) cr, sum(cache_write_tokens) cw, sum(output_tokens) o,
      min(ts) t0, max(ts) t1 FROM scoped_calls WHERE ts BETWEEN ? AND ? GROUP BY tool`, from, to);
  out.push(table(["Tool", "Sessions", "Calls", "Transcript lines / call", "Uncached in", "Cache read", "Cache write", "Output", "First", "Last"],
    inv.map((r) => [r.tool, fmt(r.s), fmt(r.c), fmt(r.rl / r.c, 2), M(r.i), M(r.cr), M(r.cw), M(r.o), r.t0.slice(0, 10), r.t1.slice(0, 10)])));
  out.push("", "_Transcript lines / call > 1 means a naive line sum over-counts tokens by that factor._", "");

  // cost per call (API-equivalent)
  const byModel = all<any>(`SELECT tool, model, sum(input_tokens) i, sum(cache_read_tokens) cr, sum(cache_write_tokens) cw, sum(output_tokens) o, count(*) c
     FROM scoped_calls WHERE ts BETWEEN ? AND ? GROUP BY 1,2 ORDER BY o DESC`, from, to);
  const cost = (r: any) => { const p = priceOf(r.model); return p ? (r.i * p.input + r.cr * p.cache_read + r.cw * p.cache_write + r.o * p.output) / 1e6 : NaN; };
  out.push("### By model (API-equivalent $ uses config/prices.json — placeholders until verified)", "");
  out.push(table(["Tool", "Model", "Calls", "Output", "Cache read", "API-eq $"],
    byModel.slice(0, 15).map((r) => [r.tool, r.model ?? "?", fmt(r.c), M(r.o), M(r.cr), fmt(cost(r))])));
  out.push("");

  // 2. Attribution coverage
  out.push("## 2. Attribution coverage", "");
  const cov = all<any>(`SELECT c.tool, a.rule, count(*) n, sum(c.output_tokens) o, sum(c.input_tokens+c.cache_read_tokens+c.cache_write_tokens) inp
     FROM scoped_calls c JOIN call_attr a USING(tool, call_id) WHERE c.ts BETWEEN ? AND ? GROUP BY 1,2 ORDER BY 1,2`, from, to);
  const totOut: Record<string, number> = {};
  for (const r of cov) totOut[r.tool] = (totOut[r.tool] ?? 0) + r.o;
  out.push(table(["Tool", "Rule", "Calls", "Output tokens", "% of tool output", "Input (all)"],
    cov.map((r) => [r.tool, r.rule, fmt(r.n), M(r.o), pct(r.o, totOut[r.tool]), M(r.inp)])));
  out.push("");

  // 3. Change economics (merged PRs in window)
  out.push("## 3. Change economics (PRs merged in window)", "");
  const prs = all<any>(`SELECT p.number, p.base_ref, p.review_tier, p.executor, p.additions + p.deletions AS loc, p.codex_rounds, p.state,
       coalesce(sum(c.output_tokens),0) o, coalesce(sum(c.input_tokens+c.cache_write_tokens),0) fresh_in,
       coalesce(sum(c.cache_read_tokens),0) cr, count(c.call_id) calls,
       coalesce(sum(CASE WHEN c.tool='codex' THEN c.output_tokens END),0) codex_o
     FROM prs p
     LEFT JOIN call_attr a ON a.pr_number = p.number
     LEFT JOIN scoped_calls c ON c.tool = a.tool AND c.call_id = a.call_id
     WHERE p.repo = ? AND p.merged_at BETWEEN ? AND ? AND p.created_at >= ?
     GROUP BY p.number`, repo, from, to, cohortFrom ?? '0000');
  const withTok = prs.filter((p) => p.calls > 0);
  out.push(cohortFrom ? `Cohort: PRs created on/after ${cohortFrom} (full token coverage).` : "", "");
  out.push(`Merged PRs: **${prs.length}** · with any attributed tokens: **${withTok.length}** (${pct(withTok.length, prs.length)}).`, "");
  const q = (f: (p: any) => number, set = withTok) => [0.5, 0.9].map((x) => quantile(set.map(f), x));
  const [o50, o90] = q((p) => p.o), [c50, c90] = q((p) => p.cr), [f50, f90] = q((p) => p.fresh_in), [k50, k90] = q((p) => p.calls);
  out.push(table(["Per merged PR (direct)", "P50", "P90"], [
    ["Model calls", fmt(k50), fmt(k90)],
    ["Output tokens", fmt(o50), fmt(o90)],
    ["Fresh input tokens (uncached + cache write)", fmt(f50), fmt(f90)],
    ["Cache-read tokens", fmt(c50), fmt(c90)],
  ]));
  out.push("");
  const tiers = ["D", "N", "S", null];
  out.push(table(["Tier", "Merged", "With tokens", "Output P50", "Output P90", "Codex rounds avg"], tiers.map((t) => {
    const set = prs.filter((p) => p.review_tier === t), st = set.filter((p) => p.calls > 0);
    return [t ?? "(none)", set.length, st.length, fmt(quantile(st.map((p) => p.o), 0.5)), fmt(quantile(st.map((p) => p.o), 0.9)),
      fmt(set.reduce((a, p) => a + p.codex_rounds, 0) / (set.length || 1), 2)];
  })));
  out.push("");

  // 4. Yield: tokens on changes that did not merge
  out.push("## 4. Yield — where attributed output went", "");
  const yieldRows = all<any>(`SELECT CASE WHEN p.merged_at IS NOT NULL THEN 'merged' WHEN p.state='CLOSED' THEN 'closed unmerged' ELSE 'still open' END st,
       count(DISTINCT p.number) prs, sum(c.output_tokens) o
     FROM scoped_calls c JOIN call_attr a USING(tool, call_id) JOIN prs p ON p.number = a.pr_number AND p.repo = ?
     WHERE c.ts BETWEEN ? AND ? GROUP BY 1`, repo, from, to);
  const yo = yieldRows.reduce((a, r) => a + r.o, 0);
  out.push(table(["PR state", "PRs", "Output tokens", "%"], yieldRows.map((r) => [r.st, r.prs, M(r.o), pct(r.o, yo)])));
  out.push("");

  // 5. Overhead: coordination + unattributed vs direct
  const ov = all<any>(`SELECT CASE WHEN a.rule NOT LIKE '%coordination' AND a.rule NOT LIKE '%unattributed' THEN 'direct' ELSE a.rule END k, sum(c.output_tokens) o
     FROM scoped_calls c JOIN call_attr a USING(tool, call_id) WHERE c.ts BETWEEN ? AND ? GROUP BY 1`, from, to);
  const direct = ov.find((r) => r.k === "direct")?.o ?? 0, total = ov.reduce((a, r) => a + r.o, 0);
  out.push("## 5. Overhead multiplier", "", `Total output / direct output = **${fmt(total / direct, 2)}x** (1.00 = every token charged to a change).`, "");
  out.push(table(["Bucket", "Output tokens", "%"], ov.map((r) => [r.k, M(r.o), pct(r.o, total)])));
  out.push("");
  return out.join("\n");
}
