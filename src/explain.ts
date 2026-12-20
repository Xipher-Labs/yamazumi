// Why a change cost what it cost: which sessions paid for it, what kind of tokens, and the
// delivery signals (size, time open, review rounds, queue entries, CI runs) that usually explain it.
// Also the week-by-week percentiles of cost per merged change.
import type { DatabaseSync } from "node:sqlite";
import { loadPricer, type Usage } from "./pricing.ts";
import type { ChangeDetail } from "./breakdown.ts";
import { ciCostAll, type RunnerClass } from "./ci-cost.ts";
import type { FleetPeriod } from "./report.ts";

export type SessionShare = { tool: string; session: string; role: string; via: "direct" | "coordination"; usd: number; calls: number; hours: number; avgContextK: number; model: string };
export type Explanation = {
  number: number; title: string; tier: string | null; priority: string | null; area: string | null; status: string;
  directUsd: number; coordinationUsd: number; tokens: { input: number; cacheRead: number; cacheWrite: number; output: number };
  sessions: SessionShare[]; lines: number; hoursOpen: number | null; reviewRounds: number; queueEntries: number; ciRuns: number; ciFailed: number;
  queueFailedChecks: number; failingWorkflow: string | null; ciUsd: number | null; drivers: string[];
};

const usdParts = (p: ReturnType<typeof loadPricer>, u: Usage) => ({
  input: p({ ...u, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0 }) ?? 0,
  cacheRead: p({ ...u, input_tokens: 0, cache_write_tokens: 0, output_tokens: 0 }) ?? 0,
  cacheWrite: p({ ...u, input_tokens: 0, cache_read_tokens: 0, output_tokens: 0 }) ?? 0,
  output: p({ ...u, input_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }) ?? 0,
});

export function explainChange(db: DatabaseSync, repo: string, number: number, pricesPath: string, ciCfg: { periods?: FleetPeriod[]; classes?: RunnerClass[] } = {}): Explanation {
  const price = loadPricer(pricesPath);
  const pr = db.prepare("SELECT * FROM prs WHERE repo=? AND number=?").get(repo, number) as any;
  if (!pr) throw new Error(`usage: PR #${number} is not in the ledger; run collect:github first`);
  const labels = String(pr.labels ?? "").split(",").filter(Boolean);
  const role = new Map((db.prepare("SELECT tool, session_id, cls FROM session_class").all() as any[]).map((r) => [r.tool + "\t" + r.session_id, r.cls]));
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const sessions: SessionShare[] = [];
  const addParts = (parts: typeof tokens, k: number) => { for (const key of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[key] += parts[key] * k; };
  const groupSql = `SELECT c.tool, c.session_id, c.model, count(*) calls, sum(c.input_tokens) input_tokens, sum(c.cache_read_tokens) cache_read_tokens,
      sum(c.cache_write_tokens) cache_write_tokens, sum(c.output_tokens) output_tokens, (julianday(max(c.ts)) - julianday(min(c.ts))) * 24 hours`;
  const collect = (rows: any[], via: "direct" | "coordination", share: (r: any) => number) => {
    const bySession = new Map<string, SessionShare>();
    for (const r of rows) {
      const k = share(r), parts = usdParts(price, r);
      const usd = (parts.input + parts.cacheRead + parts.cacheWrite + parts.output) * k;
      addParts(parts, k);
      const key = r.tool + "\t" + r.session_id;
      const s = bySession.get(key) ?? { tool: r.tool, session: r.session_id, role: role.get(key) ?? "–", via, usd: 0, calls: 0, hours: 0, avgContextK: 0, model: r.model ?? "–" };
      if (usd > s.usd) s.model = r.model ?? s.model; // the session's main model by cost
      s.usd += usd; s.calls += r.calls; s.hours = Math.max(s.hours, r.hours);
      s.avgContextK = Math.round((r.cache_read_tokens + r.input_tokens) / Math.max(r.calls, 1) / 1000);
      bySession.set(key, s);
    }
    sessions.push(...bySession.values());
  };
  collect(db.prepare(`${groupSql} FROM llm_calls c JOIN call_attr a USING(tool, call_id)
      WHERE a.pr_number=? AND a.rule IN ('1-branch','2-orca-dispatch','3-worktree','4-session') GROUP BY 1, 2, 3`).all(number) as any[], "direct", () => 1);
  // CROSS JOIN fixes the order (allocation -> its sessions' calls -> their attribution); left to
  // itself SQLite walks every attributed call of the tool.
  collect(db.prepare(`${groupSql}, ca.share FROM coord_alloc ca CROSS JOIN llm_calls c ON ca.tool = c.tool AND ca.session_id = c.session_id
      CROSS JOIN call_attr a ON a.tool = c.tool AND a.call_id = c.call_id
      WHERE ca.pr_number=? AND a.rule = '5-coordination' GROUP BY 1, 2, 3`).all(number) as any[], "coordination", (r) => r.share);
  sessions.sort((a, b) => b.usd - a.usd);

  const directUsd = sessions.filter((s) => s.via === "direct").reduce((a, s) => a + s.usd, 0);
  const coordinationUsd = sessions.filter((s) => s.via === "coordination").reduce((a, s) => a + s.usd, 0);
  const total = directUsd + coordinationUsd;
  const queueEntries = (db.prepare("SELECT count(*) n FROM pr_events WHERE repo=? AND number=? AND kind='AddedToMergeQueueEvent'").get(repo, number) as any).n;
  const ci = db.prepare(`SELECT count(*) n, coalesce(sum(conclusion='failure'), 0) failed, coalesce(sum(attempt > 1), 0) reruns FROM ci_runs WHERE repo=? AND pr_number=?`).get(repo, number) as any;
  const ciRuns = ci.n as number, ciFailed = ci.failed as number;
  const failingWorkflow = (db.prepare(`SELECT workflow, count(*) n FROM ci_runs WHERE repo=? AND pr_number=? AND conclusion='failure' GROUP BY 1 ORDER BY 2 DESC LIMIT 1`).get(repo, number) as any)?.workflow ?? null;
  const queueFailedChecks = (db.prepare(`SELECT count(*) n FROM pr_events WHERE repo=? AND number=? AND kind='RemovedFromMergeQueueEvent' AND lower(detail) IN ('failed_checks','checks_timed_out')`).get(repo, number) as any).n as number;
  // CI cost of this PR's runs: each run at its workflow's average cost that week (ci-cost.ts).
  const prRuns = db.prepare("SELECT workflow, substr(created_at, 1, 10) d FROM ci_runs WHERE repo=? AND pr_number=? AND status='completed'").all(repo, number) as any[];
  let ciUsd: number | null = null;
  if (prRuns.length) {
    const model = ciCostAll(db, repo, ciCfg);
    ciUsd = model ? prRuns.reduce((a, r) => a + model.perRunUsd(r.workflow, r.d), 0) : null;
  }
  const end = pr.merged_at ?? pr.closed_at;
  const hoursOpen = end ? (Date.parse(end) - Date.parse(pr.created_at)) / 36e5 : null;
  const lines = (pr.additions ?? 0) + (pr.deletions ?? 0);

  const drivers: string[] = [];
  const pct = (a: number) => Math.round((100 * a) / Math.max(total, 1e-9)) + "%";
  if (total && coordinationUsd / total >= 0.6) drivers.push(`Mostly coordination (${pct(coordinationUsd)}): coordinating sessions spent their attention on this PR.`);
  const cache = tokens.cacheRead + tokens.cacheWrite;
  const top = sessions.find((x) => x.via === "direct");
  if (total && cache / total >= 0.85 && (top?.avgContextK ?? 0) >= 150) {
    drivers.push(`Long contexts: cached tokens are ${pct(cache)} of the cost${tokens.cacheWrite > tokens.cacheRead ? " (mostly cache writes, so the context was rebuilt often)" : ""}${top ? `; the largest working session averaged ${top.avgContextK}k tokens per call over ${top.calls.toLocaleString("en-US")} calls` : ""}.`);
  }
  const longest = sessions.filter((s) => s.via === "direct").sort((a, b) => b.hours - a.hours)[0];
  if (longest && longest.hours >= 8) drivers.push(`A ${Math.round(longest.hours)}-hour working session.`);
  if (ciFailed >= 3 && ciFailed / Math.max(ciRuns, 1) >= 0.3) drivers.push(`CI failed ${ciFailed} of ${ciRuns} runs${failingWorkflow ? `, mostly ${failingWorkflow}` : ""}${ci.reruns ? `; ${ci.reruns} were re-runs` : ""}.`);
  if (queueFailedChecks >= 1) drivers.push(`Removed from the merge queue ${queueFailedChecks} time${queueFailedChecks > 1 ? "s" : ""} by failing or timed-out checks.`);
  else if (queueEntries >= 3) drivers.push(`Entered the merge queue ${queueEntries} times.`);
  if ((pr.codex_rounds ?? 0) >= 3) drivers.push(`${pr.codex_rounds} review rounds.`);
  if (lines >= 2000) drivers.push(`Large change: ${lines.toLocaleString("en-US")} lines.`);
  if (hoursOpen != null && hoursOpen >= 72) drivers.push(`Open for ${Math.round(hoursOpen / 24)} days.`);
  if (!drivers.length) drivers.push("No single driver stands out.");

  return {
    number, title: pr.title ?? "", tier: pr.review_tier ?? null, priority: labels.find((l) => /^P[0-3]$/.test(l)) ?? null,
    area: labels.find((l) => l.startsWith("area:"))?.slice(5) ?? null, status: pr.merged_at ? "merged" : pr.closed_at ? "closed" : "open",
    directUsd, coordinationUsd, tokens, sessions, lines, hoursOpen, reviewRounds: pr.codex_rounds ?? 0, queueEntries, ciRuns, ciFailed, queueFailedChecks, failingWorkflow, ciUsd, drivers,
  };
}

const money = (x: number) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function explainMarkdown(e: Explanation): string {
  const total = e.directUsd + e.coordinationUsd;
  const t = e.tokens;
  return [`# #${e.number} · ${e.title}`, "",
    `${e.status} · tier ${e.tier ?? "–"} · ${e.priority ?? "no priority"} · area ${e.area ?? "–"} · ${e.lines.toLocaleString("en-US")} lines · open ${e.hoursOpen == null ? "–" : Math.round(e.hoursOpen) + " h"} · ${e.reviewRounds} review rounds · ${e.queueEntries} queue entries · ${e.ciRuns} CI runs (${e.ciFailed} failed)`, "",
    `**${money(total)}** of agent work = direct ${money(e.directUsd)} + coordination ${money(e.coordinationUsd)}${e.ciUsd != null ? ` · CI ${money(e.ciUsd)} · **${money(total + e.ciUsd)} in total**` : ""}`, "",
    `By token type: input ${money(t.input)} · cache reads ${money(t.cacheRead)} · cache writes ${money(t.cacheWrite)} · output ${money(t.output)}`, "",
    "## Why", "", ...e.drivers.map((d) => `- ${d}`), "",
    "## Sessions that paid for it", "",
    "Coordination rows show the session's whole size; only its allocated share is charged here.", "",
    "| Session | Role | Via | USD | Calls | Hours | Avg context | Model |", "|---|---|---|---|---|---|---|---|",
    ...e.sessions.slice(0, 10).map((s) => `| ${s.tool} ${s.session.slice(0, 8)} | ${s.role} | ${s.via} | ${money(s.usd)} | ${s.calls.toLocaleString("en-US")} | ${s.hours.toFixed(1)} | ${s.avgContextK}k | ${s.model} |`), ""].join("\n");
}

const pq = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * p)]; };
export type WeekPercentiles = { week: string; n: number; p50: number; p90: number; p99: number; max: number; total: number; coverage: number }; // coverage: share with any agent spend

/** Cost per merged change by the week it merged: percentiles, never the mean. */
export function weeklyPercentiles(changes: ChangeDetail[]): WeekPercentiles[] {
  const g = new Map<string, number[]>();
  for (const c of changes) {
    if (c.status === "discarded") continue;
    const t = new Date(c.date + "T00:00:00Z"), w = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
    (g.get(w) ?? g.set(w, []).get(w)!).push(c.agent_usd);
  }
  return [...g.entries()].sort().map(([week, xs]) => ({ week, n: xs.length, p50: pq(xs, 0.5), p90: pq(xs, 0.9), p99: pq(xs, 0.99), max: Math.max(...xs), total: xs.reduce((a, x) => a + x, 0), coverage: xs.filter((x) => x > 0).length / xs.length }));
}

/** Share of completed CI runs that failed, by the week they started (for annotating trends). */
export function weeklyCiFailure(db: DatabaseSync, repo: string, from: string, to: string): Map<string, { runs: number; failed: number; topWorkflow: string | null }> {
  const out = new Map<string, { runs: number; failed: number; topWorkflow: string | null }>();
  for (const r of db.prepare(`SELECT date(created_at, 'weekday 0', '-6 days') w, count(*) runs, sum(conclusion='failure') failed FROM ci_runs
      WHERE repo=? AND status='completed' AND created_at >= ? AND created_at < ? GROUP BY 1`).all(repo, from, to) as any[]) out.set(r.w, { runs: r.runs, failed: r.failed, topWorkflow: null });
  for (const r of db.prepare(`SELECT w, workflow FROM (SELECT date(created_at, 'weekday 0', '-6 days') w, workflow, count(*) n,
      row_number() OVER (PARTITION BY date(created_at, 'weekday 0', '-6 days') ORDER BY count(*) DESC) rn
      FROM ci_runs WHERE repo=? AND conclusion='failure' AND created_at >= ? AND created_at < ? GROUP BY 1, 2) WHERE rn = 1`).all(repo, from, to) as any[]) {
    const x = out.get(r.w); if (x) x.topWorkflow = r.workflow;
  }
  return out;
}
