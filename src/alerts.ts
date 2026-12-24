// Alerts: threshold rules over the last N days, evaluated on demand (`yamazumi alerts`) or by the
// hub once a day. Optional webhook (Slack-compatible {"text": ...}); nothing is sent unless a
// webhook is configured.
//
// Rules live in ~/.config/yamazumi/alerts.json:
//   { "days": 7, "webhook": "https://hooks.slack.com/...",
//     "rules": [ { "metric": "p90_cost_per_change_usd", "above": 40 },
//                { "metric": "ci_failed_share", "above": 0.2 },
//                { "metric": "not_merged_share", "above": 0.3 },
//                { "metric": "queue_yield", "below": 0.6 } ] }
import type { DatabaseSync } from "node:sqlite";
import { outcomes, sumOf } from "./outcomes.ts";
import { changeDetails } from "./breakdown.ts";
import { periodRows } from "./months.ts";
import { runChecks } from "./checks.ts";
import type { FleetPeriod } from "./report.ts";
import type { RunnerClass } from "./ci-cost.ts";

export const METRICS = {
  cost_per_merged_change_usd: "Agent spend per merged change",
  p50_cost_per_change_usd: "P50 agent cost per merged change",
  p90_cost_per_change_usd: "P90 agent cost per merged change",
  not_merged_share: "Share of agent spend that did not go into a merged change",
  overhead: "Overhead (total ÷ direct spend)",
  ci_failed_share: "Share of CI runs that failed",
  queue_yield: "Merge-queue yield (merges ÷ entries)",
  ci_cancelled_share: "Share of CI runs that were cancelled",
  merged_per_day: "Pull requests merged per day",
  lead_time_p50_hours: "P50 hours from opening to merging a pull request",
  invariant_failures: "Attribution invariants failing",
} as const;
export type Metric = keyof typeof METRICS;
export type Rule = { metric: Metric; above?: number; below?: number };
export type AlertConfig = { days?: number; webhook?: string; rules?: Rule[] };
export type Alert = { metric: Metric; label: string; value: number; threshold: string };

export function metricsFor(db: DatabaseSync, repo: string, prices: string, from: string, to: string, o: { fleet?: FleetPeriod[]; classes?: RunnerClass[] } = {}): Partial<Record<Metric, number>> {
  const out = outcomes(db, repo, prices, from, to);
  const direct = sumOf(out, "direct:"), merged = sumOf(out, ":merged");
  const xs = changeDetails(db, repo, prices, { from, to, fleet: o.fleet, classes: o.classes }).filter((c) => c.status !== "discarded").map((c) => c.agent_usd).sort((a, b) => a - b);
  const q = (p: number) => (xs.length ? xs[Math.floor((xs.length - 1) * p)] : undefined);
  const ci = db.prepare(`SELECT count(*) n, sum(conclusion='failure') f, sum(conclusion='cancelled') c FROM ci_runs WHERE repo=? AND status='completed' AND created_at >= ? AND created_at < ?`).get(repo, from, to) as any;
  const qe = db.prepare(`SELECT sum(kind='AddedToMergeQueueEvent') adds, sum(kind='RemovedFromMergeQueueEvent' AND lower(detail)='merged') merged FROM pr_events WHERE repo=? AND at >= ? AND at < ?`).get(repo, from, to) as any;
  const [row] = periodRows(db, repo, prices, [{ label: "window", from, end: to }], { ...o, until: to });
  const m: Partial<Record<Metric, number>> = {
    cost_per_merged_change_usd: out.merged ? out.total / out.merged : undefined,
    p50_cost_per_change_usd: q(0.5), p90_cost_per_change_usd: q(0.9),
    not_merged_share: out.total ? (out.total - merged) / out.total : undefined,
    overhead: direct ? out.total / direct : undefined,
    ci_failed_share: ci.n ? ci.f / ci.n : undefined,
    ci_cancelled_share: ci.n ? ci.c / ci.n : undefined,
    merged_per_day: row.mergedPerDay,
    lead_time_p50_hours: row.leadP50h ?? undefined,
    queue_yield: qe.adds ? qe.merged / qe.adds : undefined,
    invariant_failures: runChecks(db, repo, prices).filter((f) => f.kind === "invariant" && !f.ok).length,
  };
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined));
}

export function evaluate(values: Partial<Record<Metric, number>>, rules: Rule[]): Alert[] {
  const alerts: Alert[] = [];
  for (const r of rules) {
    const v = values[r.metric];
    if (v === undefined || !(r.metric in METRICS)) continue;
    if (r.above !== undefined && v > r.above) alerts.push({ metric: r.metric, label: METRICS[r.metric], value: v, threshold: `above ${r.above}` });
    if (r.below !== undefined && v < r.below) alerts.push({ metric: r.metric, label: METRICS[r.metric], value: v, threshold: `below ${r.below}` });
  }
  return alerts;
}

export const DEFAULT_RULES: Rule[] = [
  { metric: "invariant_failures", above: 0 },
  { metric: "not_merged_share", above: 0.3 },
  { metric: "ci_failed_share", above: 0.2 },
  { metric: "queue_yield", below: 0.6 },
];

const fmt = (m: Metric, v: number) => (m.endsWith("_usd") ? "USD " + v.toFixed(2) : m.endsWith("share") || m === "queue_yield" ? (100 * v).toFixed(1) + "%" : v.toFixed(2));

export function alertText(repo: string, from: string, to: string, alerts: Alert[]): string {
  if (!alerts.length) return `Yamazumi · ${repo} · ${from} to ${to}: no alerts.`;
  return [`Yamazumi · ${repo} · ${from} to ${to}: ${alerts.length} alert${alerts.length > 1 ? "s" : ""}`,
    ...alerts.map((a) => `• ${a.label}: ${fmt(a.metric, a.value)} (${a.threshold.replace(/(above|below) ([\d.]+)/, (_, w, n) => `${w} ${fmt(a.metric, Number(n))}`)})`)].join("\n");
}

export async function sendWebhook(url: string, text: string) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`webhook answered ${res.status}`);
}
