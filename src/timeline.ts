// Months with their weeks inside, for the PDF report and the interactive one. Weeks are ISO weeks
// (Monday to Sunday) cut at month borders, so the weeks of a month add up to that month.
import type { DatabaseSync } from "node:sqlite";
import type { PathPoint, ShiftRow } from "./charts.ts";
import { changeDetails, type ChangeDetail } from "./breakdown.ts";
import { monthsBack, periodRows, type MonthRow, type Period } from "./months.ts";
import type { FleetPeriod } from "./report.ts";
import type { RunnerClass } from "./ci-cost.ts";

export type TimelineMetric = { key: string; label: string; unit: "n" | "usd" | "pct" | "h" | "min"; better: "up" | "down"; alert: string | null; about: string };

/** Rates only: they compare across periods of different length. `alert` is the name in alerts.json. */
export const TIMELINE_METRICS: TimelineMetric[] = [
  { key: "mergedPerDay", label: "Merged per day", unit: "n", better: "up", alert: "merged_per_day", about: "Pull requests merged per calendar day." },
  { key: "leadP50h", label: "Lead time, P50", unit: "h", better: "down", alert: "lead_time_p50_hours", about: "Hours from opening a pull request to merging it, typical case." },
  { key: "perMergedUsd", label: "Agent spend per merged change", unit: "usd", better: "down", alert: "cost_per_merged_change_usd", about: "All agent spend of the period, including work that did not merge, divided by merged changes." },
  { key: "p50Usd", label: "Cost per change, P50", unit: "usd", better: "down", alert: "p50_cost_per_change_usd", about: "Agent cost of the typical merged change." },
  { key: "p90Usd", label: "Cost per change, P90", unit: "usd", better: "down", alert: "p90_cost_per_change_usd", about: "One change in ten costs more than this." },
  { key: "notMergedShare", label: "Spend that did not merge", unit: "pct", better: "down", alert: "not_merged_share", about: "Share of agent spend on open, closed or reverted pull requests, or on no pull request." },
  { key: "queueYield", label: "Merge-queue yield", unit: "pct", better: "up", alert: "queue_yield", about: "Merges divided by queue entries. 100% means every entry merged the first time." },
  { key: "ciPerMergedUsd", label: "CI cost per merged change", unit: "usd", better: "down", alert: null, about: "Hosted, provider and self-hosted CI cost divided by merged changes." },
  { key: "ciMinPerMerged", label: "CI minutes per merged change", unit: "min", better: "down", alert: null, about: "Runner minutes of every CI run, failed and cancelled ones included, divided by merged changes." },
  { key: "ciFailedShare", label: "CI runs that failed", unit: "pct", better: "down", alert: "ci_failed_share", about: "Share of completed CI runs that failed." },
  { key: "ciCancelledShare", label: "CI runs cancelled", unit: "pct", better: "down", alert: "ci_cancelled_share", about: "Share of completed CI runs that were cancelled." },
];

export type TimelinePoint = { label: string; from: string; to: string; days: number; partial: boolean; merged: number; coverage: number | null; values: Record<string, number | null> };
export type TimelineMonth = TimelinePoint & { weeks: TimelinePoint[] };

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** ISO weeks cut at the borders of month `m` (YYYY-MM). */
export function weeksOfMonth(m: string): Period[] {
  const end = Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1), out: Period[] = [];
  for (let t = Date.parse(m + "-01T00:00:00Z"); t < end;) {
    const stop = Math.min(end, t + (7 - ((new Date(t).getUTCDay() + 6) % 7)) * 864e5);
    const a = new Date(t).getUTCDate(), b = new Date(stop - 864e5).getUTCDate();
    out.push({ label: a === b ? `${a}` : `${a}–${b}`, from: iso(t), end: iso(stop) });
    t = stop;
  }
  return out;
}

const AGENT = new Set(["perMergedUsd", "p50Usd", "p90Usd", "notMergedShare"]);
/** Missing data is null, never a low bar: agent cost needs 60% coverage, CI cost every day collected. */
function point(r: MonthRow): TimelinePoint {
  const values = Object.fromEntries(TIMELINE_METRICS.map(({ key }) => {
    let v = (r as any)[key] as number | null;
    if (AGENT.has(key) && (r.coverage ?? 0) < 0.6) v = null;
    if (key === "ciPerMergedUsd" && (!r.ciRuns || (!r.ciCovered && !r.partial))) v = null;
    return [key, v];
  }));
  return { label: r.month, from: r.from, to: r.to, days: r.days, partial: r.partial, merged: r.merged, coverage: r.coverage, values };
}

/** Timeline plus the plain month rows behind it, so a report computes the periods once. */
export function timelineRows(db: DatabaseSync, repo: string, prices: string, o: { months?: number; until?: string; fleet?: FleetPeriod[]; classes?: RunnerClass[]; changes?: ChangeDetail[] } = {}): { months: TimelineMonth[]; rows: MonthRow[] } {
  const until = o.until ?? iso(Date.now() + 864e5);
  const opts = { fleet: o.fleet, classes: o.classes, until, changes: o.changes ?? changeDetails(db, repo, prices, { fleet: o.fleet, classes: o.classes }) };
  const months = monthsBack(o.months ?? 3, until);
  const weeks = months.map((m) => weeksOfMonth(m).filter((w) => w.from < until));
  const flat = periodRows(db, repo, prices, [...months.map((m) => ({ label: m, from: m + "-01", end: iso(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1)) })), ...weeks.flat()], opts);
  let k = months.length;
  const kept = months.map((_, i) => ({ row: flat[i], weeks: weeks[i].map(() => flat[k++]) })).filter(({ row }) => row.opened || row.merged || row.ciRuns);
  return { rows: kept.map((x) => x.row), months: kept.map(({ row, weeks: w }) => ({ ...point(row), weeks: w.map(point) })) };
}

export const timeline = (...a: Parameters<typeof timelineRows>): TimelineMonth[] => timelineRows(...a).months;

/** Weeks with agent data as points of output against cost. */
export function weekPath(months: TimelineMonth[]): PathPoint[] {
  return months.flatMap((m) => m.weeks).filter((w) => w.values.mergedPerDay && w.values.perMergedUsd != null && (w.coverage ?? 0) >= 0.6 && w.days >= 3)
    .map((w) => ({ label: new Date(w.from + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }), x: w.values.mergedPerDay!, y: w.values.perMergedUsd!, partial: w.partial || w.days < 7 }));
}

/** Every rate of two periods, ready for the "what changed" chart. */
export function shiftRows(was: TimelinePoint, now: TimelinePoint): ShiftRow[] {
  const text = (u: string, v: number) => (u === "usd" ? "$" + v.toFixed(v < 100 ? 2 : 0) : u === "pct" ? (100 * v).toFixed(0) + "%" : u === "min" ? Math.round(v) + " min" : u === "h" ? (v < 48 ? v.toFixed(1) + " h" : (v / 24).toFixed(1) + " d") : v.toFixed(1));
  return TIMELINE_METRICS.flatMap((m) => { const a = was.values[m.key], b = now.values[m.key]; return a && b ? [{ label: m.label, was: a, now: b, better: m.better, wasText: text(m.unit, a), nowText: text(m.unit, b) }] : []; });
}

/** One metric: each month is a wide band with its own value, its weeks are the bars inside. Bars
 *  that break `rule` are vermilion. Self-contained on purpose: the interactive report ships this
 *  same function to the browser with toString(), so it cannot use anything outside its body. */
export function panelSvg(metric: { key: string; label: string; unit: string }, months: TimelineMonth[], o: { w?: number; h?: number; rule?: { above?: number; below?: number } | null; selected?: string | null } = {}): string {
  const W = o.w ?? 430, H = o.h ?? 150, top = 20, bottom = 34, base = H - bottom;
  const fmt = (v: number) => (metric.unit === "usd" ? "$" + v.toFixed(v < 100 ? 2 : 0) : metric.unit === "pct" ? (100 * v).toFixed(0) + "%" : metric.unit === "min" ? Math.round(v).toLocaleString("en-US") + " min" : metric.unit === "h" ? (v < 48 ? v.toFixed(1) + " h" : (v / 24).toFixed(1) + " d") : v.toFixed(1));
  const val = (p: TimelinePoint) => p.values[metric.key];
  const limit = o.rule ? (o.rule.above ?? o.rule.below ?? null) : null;
  const all = months.flatMap((m) => [m, ...m.weeks]).map(val).filter((v): v is number => v != null);
  const max = Math.max(...all, limit ?? 0, 1e-9), y = (v: number) => ((base - top) * v) / max;
  const broken = (v: number) => !!o.rule && ((o.rule.above != null && v > o.rule.above) || (o.rule.below != null && v < o.rule.below));
  const gap = 14, slots = months.reduce((a, m) => a + m.weeks.length, 0), slot = (W - gap * (months.length - 1)) / Math.max(1, slots);
  const bar = Math.min(24, slot * 0.56);
  let x = 0, svg = "";
  for (const m of months) {
    const w = slot * m.weeks.length, mv = val(m), sel = o.selected === m.from;
    const name = new Date(m.from + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
    svg += `<g class="month${sel ? " sel" : ""}" data-from="${m.from}">`;
    if (mv != null) svg += `<rect x="${x.toFixed(1)}" y="${(base - y(mv)).toFixed(1)}" width="${w.toFixed(1)}" height="${y(mv).toFixed(1)}" fill="#E4E3DA"/><line x1="${x.toFixed(1)}" x2="${(x + w).toFixed(1)}" y1="${(base - y(mv)).toFixed(1)}" y2="${(base - y(mv)).toFixed(1)}" stroke="#8A8FB0" stroke-width="1.5"/>`;
    m.weeks.forEach((p, i) => {
      const v = val(p), cx = x + slot * (i + 0.5), h = v == null ? 0 : Math.max(1.5, y(v)), r = Math.min(3, bar / 2, h);
      const l = cx - bar / 2, t = base - h;
      svg += v == null ? `<text x="${cx.toFixed(1)}" y="${base - 4}" text-anchor="middle" class="lbl">–</text>`
        : `<path d="M${l.toFixed(1)} ${base}V${(t + r).toFixed(1)}q0 ${-r} ${r} ${-r}H${(l + bar - r).toFixed(1)}q${r} 0 ${r} ${r}V${base}Z" fill="${broken(v) ? "#ED4824" : "#151B46"}"${p.partial ? ' fill-opacity=".62"' : ""}/>`;
      if (slot >= 13) svg += `<text x="${cx.toFixed(1)}" y="${base + 13}" text-anchor="middle" class="lbl tick">${slot >= 34 ? p.label : p.label.split("–")[0]}</text>`;
      svg += `<rect class="hit" x="${(x + slot * i).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${base + 16}" fill="transparent" data-week="${p.from}" data-month="${m.from}"/>`;
    });
    svg += `<text x="${(x + w / 2).toFixed(1)}" y="${base + 29}" text-anchor="middle" class="lbl name">${name} <tspan class="val">${mv == null ? "no data" : fmt(mv)}</tspan></text></g>`;
    x += w + gap;
  }
  if (limit != null) svg += `<line x1="0" x2="${W}" y1="${(base - y(limit)).toFixed(1)}" y2="${(base - y(limit)).toFixed(1)}" stroke="#ED4824" stroke-dasharray="4 3"/><text x="${W}" y="${(base - y(limit) - 4).toFixed(1)}" text-anchor="end" class="lbl" stroke="#FAF9F4" stroke-width="4" stroke-linejoin="round" paint-order="stroke">limit ${fmt(limit)}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${metric.label}, by month and week"><line x1="0" x2="${W}" y1="${base}" y2="${base}" stroke="#D9D8D0"/>${svg}</svg>`;
}
