// Cost per change, sliced by any dimension a pull request carries (labels, review tier,
// executor, author, size, team), with attribution coverage and an estimate of CI cost.
//
// Per-change cost comes from export-changes. On top of it:
// - coverage: share of a change's agent cost that comes from branch, dispatch or worktree
//   evidence (rules 1-3). Session matches (rule 4) are approximate; coordination is allocated.
// - CI: each run's runner hours are estimated as the average runner hours per run of the same
//   workflow, measured on sampled jobs. CI dollars spread the fixed fleet cost of each day over
//   that day's estimated runner hours (fleet periods, see docs/CI.md).
import type { DatabaseSync } from "node:sqlite";
import { exportChanges, type ChangeRow } from "./export-changes.ts";
import { loadPricer } from "./pricing.ts";
import type { FleetPeriod } from "./report.ts";
import { ciCostAll, type RunnerClass } from "./ci-cost.ts";

export type Teams = Record<string, { labels?: string[]; authors?: string[] }>;

export type ChangeDetail = ChangeRow & {
  number: number; agent_usd: number; confident_usd: number; labels: string[]; tier: string | null;
  executor: string | null; author: string | null; lines: number; ci_runs: number; ci_runner_h: number; ci_usd: number | null;
  title?: string | null; head_ref?: string | null;
};

export function changeDetails(db: DatabaseSync, repo: string, pricesPath: string, opts: { from?: string; to?: string; windowDays?: number; fleet?: FleetPeriod[]; classes?: RunnerClass[]; unpricedPrs?: Set<number> } = {}): ChangeDetail[] {
  const rows = exportChanges(db, repo, pricesPath, opts);
  const price = loadPricer(pricesPath);
  const confident = new Map<number, number>();
  for (const r of db.prepare(`SELECT a.pr_number n, c.model, sum(c.input_tokens) input_tokens, sum(c.cache_read_tokens) cache_read_tokens,
      sum(c.cache_write_tokens) cache_write_tokens, sum(c.output_tokens) output_tokens
    FROM llm_calls c JOIN call_attr a USING(tool, call_id) WHERE a.rule IN ('1-branch','2-orca-dispatch','3-worktree') AND a.pr_number IS NOT NULL
    GROUP BY 1, 2`).all() as any[]) confident.set(r.n, (confident.get(r.n) ?? 0) + (price(r) ?? 0));

  const meta = new Map((db.prepare("SELECT number, title, head_ref, labels, review_tier, executor, author, additions, deletions FROM prs WHERE repo=?").all(repo) as any[]).map((p) => [p.number, p]));

  // CI: each run costs the average of its workflow that week (hosted minutes at list price,
  // self-hosted CPU minutes at the fleet's daily rate; see ci-cost.ts). A PR's CI cost is unknown
  // when one of its runs falls on a day with self-hosted jobs but no fleet price.
  const runs = db.prepare("SELECT pr_number n, workflow, substr(created_at, 1, 10) d FROM ci_runs WHERE repo=? AND status='completed' AND pr_number IS NOT NULL").all(repo) as any[];
  const model = runs.length ? ciCostAll(db, repo, { periods: opts.fleet, classes: opts.classes }) : null;
  const hRun = new Map((db.prepare(`SELECT r.workflow, sum(max(0, (julianday(j.completed_at) - julianday(j.started_at)) * 24)) / count(DISTINCT r.run_id) h
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? GROUP BY 1`).all(repo) as any[]).map((r) => [r.workflow, r.h as number]));
  const priced = (d: string) => (opts.fleet ?? []).some((f) => d >= f.from && (!f.to || d < f.to));
  const ci = new Map<number, { runs: number; h: number; usd: number; priced: boolean }>();
  for (const r of runs) {
    const c = ci.get(r.n) ?? { runs: 0, h: 0, usd: 0, priced: true };
    c.runs++; c.h += hRun.get(r.workflow) ?? 0; c.usd += model?.perRunUsd(r.workflow, r.d) ?? 0;
    if (!priced(r.d)) c.priced = false;
    ci.set(r.n, c);
  }

  return rows.map((r) => {
    const number = Number(r.id.slice(3)), m = meta.get(number) ?? {}, c = ci.get(number);
    return {
      ...r, number, agent_usd: r.direct_usd + r.coordination_usd, confident_usd: confident.get(number) ?? 0,
      labels: String(m.labels ?? "").split(",").filter(Boolean), tier: m.review_tier ?? null, executor: m.executor ?? null,
      author: m.author ?? null, lines: (m.additions ?? 0) + (m.deletions ?? 0),
      title: m.title ?? null, head_ref: m.head_ref ?? null,
      ci_runs: c?.runs ?? 0, ci_runner_h: c?.h ?? 0, ci_usd: c && c.priced ? c.usd : null,
    };
  });
}

const SIZE = (n: number) => (n < 50 ? "XS <50 lines" : n < 300 ? "S 50-299" : n < 1000 ? "M 300-999" : "L 1000+");

/** A dimension name → a function returning the change's group. `label:<prefix>` takes the first label with that prefix. */
export function dimension(name: string, teams: Teams = {}): (c: ChangeDetail) => string {
  if (name === "area") name = "label:area:";
  if (name.startsWith("label:")) { const pre = name.slice(6); return (c) => c.labels.find((l) => l.startsWith(pre))?.slice(pre.length) ?? "(none)"; }
  switch (name) {
    case "priority": return (c) => c.labels.find((l) => /^P[0-3]$/.test(l)) ?? "(none)";
    case "tier": return (c) => c.tier ?? "(none)";
    case "executor": return (c) => c.executor ?? "(none)";
    case "author": return (c) => c.author ?? "(none)";
    case "size": return (c) => SIZE(c.lines);
    case "status": return (c) => c.status;
    case "week": return (c) => { const t = new Date(c.date + "T00:00:00Z"); return new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10); };
    case "team": return (c) => Object.entries(teams).find(([, t]) => t.labels?.some((l) => c.labels.includes(l)) || (c.author && t.authors?.includes(c.author)))?.[0] ?? "(no team)";
    default: throw new Error(`usage: unknown dimension "${name}". Use area, label:<prefix>, priority, tier, executor, author, size, status, week or team.`);
  }
}

const q = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * p)]; };
const money = (x: number) => (Number.isFinite(x) ? "USD " + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "–");
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(0) + "%" : "–");

export function breakdownTable(changes: ChangeDetail[], by: string, teams: Teams = {}): string {
  const key = dimension(by, teams);
  const groups = new Map<string, ChangeDetail[]>();
  for (const c of changes) (groups.get(key(c)) ?? groups.set(key(c), []).get(key(c))!).push(c);
  const rows = [...groups.entries()].sort((a, b) => b[1].reduce((s, c) => s + c.agent_usd, 0) - a[1].reduce((s, c) => s + c.agent_usd, 0));
  const head = `| ${by} | Changes | Merged | Discarded | Agent USD | Median per change | P90 | Confident attribution | No direct spend | CI USD |\n|---|---|---|---|---|---|---|---|---|---|`;
  return head + "\n" + rows.map(([k, cs]) => {
    const total = cs.reduce((s, c) => s + c.agent_usd, 0), conf = cs.reduce((s, c) => s + c.confident_usd, 0);
    const ciKnown = cs.filter((c) => c.ci_usd != null);
    return `| ${k} | ${cs.length} | ${cs.filter((c) => c.status !== "discarded").length} | ${cs.filter((c) => c.status === "discarded").length} | ${money(total)} | ${money(q(cs.map((c) => c.agent_usd), 0.5))} | ${money(q(cs.map((c) => c.agent_usd), 0.9))} | ${pct(conf, total)} | ${pct(cs.filter((c) => c.direct_usd === 0).length, cs.length)} | ${ciKnown.length ? money(ciKnown.reduce((s, c) => s + c.ci_usd!, 0)) : "–"} |`;
  }).join("\n");
}

/** The most expensive changes, with the signals that usually explain them. */
export function topChanges(changes: ChangeDetail[], n = 10): string {
  const top = [...changes].sort((a, b) => b.agent_usd - a.agent_usd).slice(0, n);
  return `| Change | Status | Agent USD | Coordination share | Lines | Minutes open | CI runs | Tier |\n|---|---|---|---|---|---|---|---|\n` +
    top.map((c) => `| #${c.number} | ${c.status} | ${money(c.agent_usd)} | ${pct(c.coordination_usd, c.agent_usd)} | ${c.lines.toLocaleString("en-US")} | ${c.minutes.toLocaleString("en-US")} | ${c.ci_runs} | ${c.tier ?? "–"} |`).join("\n");
}
