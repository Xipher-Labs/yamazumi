// Month-by-month comparison: delivery (GitHub), agent spend and CI, side by side, with how much
// of each month the agent data actually covers. The current month runs to date; rates (per day,
// per merged change, shares, percentiles) are what compare across months of different length.
//
// Coverage matters: agent session logs are local files that tools delete (Claude Code keeps 30
// days by default), so older months can have complete GitHub and CI data but partial agent
// spend. A month whose coverage is low compares delivery and CI, not cost per change.
import type { DatabaseSync } from "node:sqlite";
import { outcomes, sumOf } from "./outcomes.ts";
import { changeDetails, type ChangeDetail } from "./breakdown.ts";
import { ciCost, type RunnerClass } from "./ci-cost.ts";
import type { FleetPeriod } from "./report.ts";

export type MonthRow = {
  month: string; from: string; to: string; days: number; partial: boolean;
  opened: number; merged: number; closedUnmerged: number; closedShare: number | null;
  mergedPerDay: number; leadP50h: number | null; leadP90h: number | null;
  queueEntries: number; queueYield: number | null;
  agentUsd: number; perMergedUsd: number | null; p50Usd: number | null; p90Usd: number | null; p99Usd: number | null;
  notMergedShare: number | null; coverage: number | null; // merged changes with any attributed agent spend
  ciRuns: number; ciRunnerHours: number; ciMinPerRun: number | null; ciMinPerMerged: number | null; ciUsd: number; ciPerMergedUsd: number | null; ciFailedShare: number | null; ciCancelledShare: number | null;
  ciCovered: boolean; // CI runs were collected for the whole month
};

const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) * p)] : null; };
const next = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1)).toISOString().slice(0, 7);
const prev = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1)).toISOString().slice(0, 7);

/** The last `n` calendar months, the current one to date (`until`, exclusive). */
export function monthsBack(n: number, until = new Date(Date.now() + 864e5).toISOString().slice(0, 10)): string[] {
  const last = new Date(Date.parse(until) - 864e5).toISOString().slice(0, 7);
  const out = [last];
  while (out.length < n) out.unshift(prev(out[0]));
  return out;
}

export type Period = { label: string; from: string; end: string };

/** Calendar months as periods. */
export function monthRows(db: DatabaseSync, repo: string, prices: string, months: string[], o: { fleet?: FleetPeriod[]; classes?: RunnerClass[]; until?: string } = {}): MonthRow[] {
  return periodRows(db, repo, prices, months.map((m) => ({ label: m, from: m + "-01", end: next(m) + "-01" })), o);
}

/** The last `n` periods of `days` days each, the newest ending at `until` (exclusive). */
export function spansBack(days: number, n: number, until = new Date(Date.now() + 864e5).toISOString().slice(0, 10)): Period[] {
  const out: Period[] = [];
  const md = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  for (let k = n - 1; k >= 0; k--) {
    const end = Date.parse(until) - k * days * 864e5, from = end - days * 864e5;
    out.push({ label: `${md(from)} to ${md(end - 864e5)}`, from: new Date(from).toISOString().slice(0, 10), end: new Date(end).toISOString().slice(0, 10) });
  }
  return out;
}

/** The last `n` half months (1st to 15th, 16th to month end), the newest to date. */
export function halfMonthsBack(n: number, until = new Date(Date.now() + 864e5).toISOString().slice(0, 10)): Period[] {
  const out: Period[] = [];
  const last = new Date(Date.parse(until) - 864e5);
  let y = last.getUTCFullYear(), m = last.getUTCMonth(), second = last.getUTCDate() > 15;
  const mon = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 1)).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  while (out.length < n) {
    const from = new Date(Date.UTC(y, m, second ? 16 : 1)), end = second ? new Date(Date.UTC(y, m + 1, 1)) : new Date(Date.UTC(y, m, 16));
    const lastDay = new Date(end.getTime() - 864e5).getUTCDate();
    out.unshift({ label: `${mon(y, m)} ${second ? 16 : 1}–${lastDay}`, from: from.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) });
    if (second) second = false; else { second = true; m--; if (m < 0) { m = 11; y--; } }
  }
  return out;
}

/** Any list of periods side by side (`month` holds the period's label). */
export function periodRows(db: DatabaseSync, repo: string, prices: string, periods: Period[], o: { fleet?: FleetPeriod[]; classes?: RunnerClass[]; until?: string; changes?: ChangeDetail[] } = {}): MonthRow[] {
  const until = o.until ?? new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const promo = `(coalesce(head_ref, '') LIKE 'release/%' OR coalesce(head_ref, '') IN (SELECT DISTINCT base_ref FROM prs WHERE repo=$repo AND base_ref IS NOT NULL))`;
  const ciDays = new Set((db.prepare("SELECT day FROM ci_days WHERE repo=?").all(repo) as any[]).map((r) => r.day));
  return periods.map(({ label: m, from, end }) => {
    const to = end < until ? end : until;
    const days = (Date.parse(to) - Date.parse(from)) / 864e5;
    const p = { $repo: repo, $from: from, $to: to };
    const opened = (db.prepare(`SELECT count(*) n FROM prs WHERE repo=$repo AND created_at >= $from AND created_at < $to AND NOT ${promo}`).get(p) as any).n;
    const merged = db.prepare(`SELECT (julianday(merged_at) - julianday(created_at)) * 24 h FROM prs WHERE repo=$repo AND merged_at >= $from AND merged_at < $to AND NOT ${promo}`).all(p) as any[];
    const closed = (db.prepare(`SELECT count(*) n FROM prs WHERE repo=$repo AND merged_at IS NULL AND closed_at >= $from AND closed_at < $to AND NOT ${promo}`).get(p) as any).n;
    const qe = db.prepare(`SELECT sum(kind='AddedToMergeQueueEvent') adds, sum(kind='RemovedFromMergeQueueEvent' AND lower(detail)='merged') merged FROM pr_events WHERE repo=$repo AND at >= $from AND at < $to`).get(p) as any;

    const out = outcomes(db, repo, prices, from, to);
    const mergedSpend = sumOf(out, ":merged");
    // Many periods share one pass over the ledger when the caller hands in every change.
    const changes = o.changes ? o.changes.filter((c) => c.date >= from && c.date < to) : changeDetails(db, repo, prices, { from, to, fleet: o.fleet, classes: o.classes });
    const xs = changes.filter((c) => c.status !== "discarded").map((c) => c.agent_usd);

    const ci = ciCost(db, repo, from, to, { periods: o.fleet, classes: o.classes });
    const ciUsd = ci.byWeek.reduce((a, r) => a + r.hostedUsd + r.providerUsd + r.selfHostedUsd, 0);
    const ciRunnerHours = ci.byWeek.reduce((a, r) => a + r.runnerHours, 0);
    const concl = db.prepare(`SELECT count(*) n, sum(conclusion='failure') f, sum(conclusion='cancelled') c FROM ci_runs WHERE repo=$repo AND created_at >= $from AND created_at < $to AND status='completed'`).get(p) as any;
    let ciCovered = true;
    for (let t = Date.parse(from); t < Date.parse(to); t += 864e5) if (!ciDays.has(new Date(t).toISOString().slice(0, 10))) { ciCovered = false; break; }

    const lead = merged.map((r) => r.h);
    return {
      month: m, from, to, days, partial: to < end,
      opened, merged: merged.length, closedUnmerged: closed, closedShare: merged.length + closed ? closed / (merged.length + closed) : null,
      mergedPerDay: merged.length / days, leadP50h: q(lead, 0.5), leadP90h: q(lead, 0.9),
      queueEntries: qe.adds ?? 0, queueYield: qe.adds ? (qe.merged ?? 0) / qe.adds : null,
      agentUsd: out.total, perMergedUsd: out.merged ? out.total / out.merged : null,
      p50Usd: q(xs, 0.5), p90Usd: q(xs, 0.9), p99Usd: q(xs, 0.99),
      notMergedShare: out.total ? (out.total - mergedSpend) / out.total : null,
      coverage: changes.length ? changes.filter((c) => c.agent_usd > 0).length / changes.length : null,
      ciRuns: concl.n ?? 0, ciRunnerHours, ciMinPerRun: concl.n && ciRunnerHours ? (ciRunnerHours * 60) / concl.n : null, ciMinPerMerged: merged.length && ciRunnerHours ? (ciRunnerHours * 60) / merged.length : null, ciUsd, ciPerMergedUsd: merged.length ? ciUsd / merged.length : null,
      ciFailedShare: concl.n ? concl.f / concl.n : null, ciCancelledShare: concl.n ? concl.c / concl.n : null, ciCovered,
    };
  });
}

const usd = (x: number | null) => (x == null ? "–" : "USD " + x.toLocaleString("en-US", { maximumFractionDigits: x < 100 ? 2 : 0, minimumFractionDigits: x < 100 ? 2 : 0 }));
const pct = (x: number | null) => (x == null ? "–" : `${(100 * x).toFixed(0)}%`);
const n0 = (x: number) => Math.round(x).toLocaleString("en-US");
const hrs = (x: number | null) => (x == null ? "–" : x < 48 ? `${x.toFixed(1)} h` : `${(x / 24).toFixed(1)} d`);

/** Rows as a metric × month table (months as columns read better for three to six months). */
export function monthTable(rows: MonthRow[]): { head: string[]; body: [string, ...string[]][] } {
  const head = rows.map((r) => r.month + (r.partial ? ` (to ${new Date(Date.parse(r.to) - 864e5).toISOString().slice(5, 10)})` : ""));
  const line = (label: string, f: (r: MonthRow) => string): [string, ...string[]] => [label, ...rows.map(f)];
  return {
    head, body: [
      line("PRs opened", (r) => n0(r.opened)),
      line("PRs merged", (r) => n0(r.merged)),
      line("Merged per day", (r) => r.mergedPerDay.toFixed(1)),
      line("Closed without merging", (r) => `${n0(r.closedUnmerged)} (${pct(r.closedShare)})`),
      line("Lead time P50 / P90", (r) => `${hrs(r.leadP50h)} / ${hrs(r.leadP90h)}`),
      line("Merge-queue entries / yield", (r) => `${n0(r.queueEntries)} / ${pct(r.queueYield)}`),
      line("Agent data coverage", (r) => pct(r.coverage)),
      line("Agent spend", (r) => usd(r.agentUsd)),
      line("Agent spend per merged change", (r) => usd(r.perMergedUsd)),
      line("Cost per change P50 / P90 / P99", (r) => `${usd(r.p50Usd)} / ${usd(r.p90Usd)} / ${usd(r.p99Usd)}`),
      line("Spend that did not merge", (r) => pct(r.notMergedShare)),
      line("CI runs", (r) => n0(r.ciRuns) + (r.ciCovered ? "" : " (partial)")),
      line("CI runner minutes", (r) => n0(r.ciRunnerHours * 60)),
      line("CI minutes per run, average", (r) => (r.ciMinPerRun == null ? "–" : r.ciMinPerRun.toFixed(1))),
      line("CI minutes per merged change", (r) => (r.ciMinPerMerged == null ? "–" : n0(r.ciMinPerMerged))),
      line("CI failed / cancelled runs", (r) => `${pct(r.ciFailedShare)} / ${pct(r.ciCancelledShare)}`),
      line("CI cost", (r) => usd(r.ciUsd)),
      line("CI cost per merged change", (r) => usd(r.ciPerMergedUsd)),
    ],
  };
}

export function monthsMarkdown(rows: MonthRow[]): string {
  const t = monthTable(rows);
  const low = rows.filter((r) => r.coverage != null && r.coverage < 0.6).map((r) => r.month);
  return [`| Metric | ${t.head.join(" | ")} |`, `|---|${t.head.map(() => "---").join("|")}|`, ...t.body.map((b) => `| ${b.join(" | ")} |`), "",
    "Coverage is the share of merged changes with any attributed agent spend." + (low.length ? ` ${low.join(", ")} ha${low.length > 1 ? "ve" : "s"} low coverage: agent session logs are gone from disk, so compare delivery and CI there, not agent cost.` : ""),
    rows.some((r) => !r.ciCovered) ? "CI marked partial: runs were not collected for every day of the period (`yamazumi collect:ci --ci-since YYYY-MM-DD`)." : ""].filter((x) => x !== "").join("\n");
}
