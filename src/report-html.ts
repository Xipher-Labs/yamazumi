// A print-ready delivery report in the Yamazumi look (brand manual v3.1): ivory, indigo, one
// vermilion accent for the finding, Shippori Mincho for headings and figures, M PLUS 1p for text.
// Flat bars from zero, no landscape art. Every section is skipped when its data is missing.
// Print it to PDF from a browser, or with `--pdf` when Chrome/Chromium/Edge is installed.
import type { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { outcomes, type Outcomes, sumOf } from "./outcomes.ts";
import { changeDetails, dimension, type ChangeDetail, type Teams } from "./breakdown.ts";
import { explainChange, weeklyPercentiles, weeklyCiFailure } from "./explain.ts";
import { runChecks } from "./checks.ts";
import { queueHealth } from "./queue.ts";
import type { FleetPeriod } from "./report.ts";
import { ciCost, sampleScale, type RunnerClass } from "./ci-cost.ts";
import { BILLING, fleetSavings, type Savings, type SavingsConfig } from "./ci-savings.ts";
import { blocksSvg, calendarSvg, flowSvg, gapSvg, pathSvg, rangeSvg, shiftSvg, waffleSvg, type Flow, type ShiftRow } from "./charts.ts";
import { ciCapacity, type HostSpec } from "./ci-capacity.ts";
import { monthTable } from "./months.ts";
import { panelSvg, shiftRows, timelineRows, TIMELINE_METRICS, weekPath, type TimelineMonth } from "./timeline.ts";

const ASSETS = new URL("../web/assets/", import.meta.url).pathname;
const INK = "#151B46", VER = "#ED4824", SEC = "#535974", IVORY = "#FAF9F4", LINE = "#D9D8D0", INK2 = "#5A6090", INK3 = "#A9ACC6";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const usd = (x: number, dp = 0) => (Number.isFinite(x) ? "USD " + x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) : "–");
const n0 = (x: number) => (Number.isFinite(x) ? Math.round(x).toLocaleString("en-US") : "–");
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + "%" : "–");
const day = (d: string) => new Date(d.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const short = (d: string) => new Date(d.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" });
const q = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * p)]; };

function font(file: string): string {
  const p = ASSETS + file;
  return existsSync(p) ? `url(data:font/ttf;base64,${readFileSync(p).toString("base64")})` : "local(serif)";
}

function hbar(items: { label: string; v: number; c?: string }[], unit: (v: number) => string, w = 540): string {
  const max = Math.max(...items.map((i) => i.v), 1e-9), labelW = 200, barW = w - labelW - 120, row = 32;
  return `<svg viewBox="0 0 ${w} ${items.length * row}" width="${w}" height="${items.length * row}" role="img">${items.map((it, k) => {
    const y = k * row, bw = Math.max(1.5, (barW * it.v) / max);
    return `<text x="0" y="${y + row / 2 + 4}" class="lbl">${esc(it.label)}</text><rect x="${labelW}" y="${y + 8}" width="${bw}" height="${row - 16}" fill="${it.c ?? (it.v === max ? VER : INK)}"/><text x="${labelW + bw + 8}" y="${y + row / 2 + 4}" class="val">${esc(unit(it.v))}</text>`;
  }).join("")}</svg>`;
}

/** Stacked columns, one per week. */
function stackedWeeks(weeks: { label: string; parts: number[] }[], colors: string[], W = 970, H = 150): string {
  const base = H - 20, tot = (p: number[]) => p.reduce((a, v) => a + v, 0), max = Math.max(...weeks.map((w) => tot(w.parts)), 1), slot = W / weeks.length, bw = Math.min(70, slot * 0.6);
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img"><line x1="0" x2="${W}" y1="${base}" y2="${base}" stroke="${LINE}"/>${weeks.map((w, i) => {
    const x = slot * i + (slot - bw) / 2; let y = base;
    const bars = w.parts.map((v, k) => { const h = ((base - 22) * v) / max; y -= h; return h > 0.4 ? `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(0.6, h - (k ? 1.5 : 0))}" fill="${colors[k]}"/>` : ""; }).join("");
    return `${bars}<text x="${x + bw / 2}" y="${y - 6}" text-anchor="middle" class="val">${n0(tot(w.parts))}</text><text x="${x + bw / 2}" y="${H - 4}" text-anchor="middle" class="lbl">${esc(w.label)}</text>`;
  }).join("")}</svg>`;
}

/** How changes and spend are spread over cost ranges: many cheap changes, few expensive ones. */
function costSpread(xs: number[], W = 970, H = 178): string {
  const edges = [0, 1, 2, 5, 10, 20, 50, 100, Infinity], sum = xs.reduce((a, v) => a + v, 0), base = H - 22;
  const bins = edges.slice(1).map((hi, i) => { const b = xs.filter((v) => v >= edges[i] && v < hi); return { label: hi === Infinity ? `USD ${edges[i]} or more` : i ? `${edges[i]}–${hi}` : "under 1", n: b.length / xs.length, usd: b.reduce((a, v) => a + v, 0) / sum }; });
  const max = Math.max(...bins.flatMap((b) => [b.n, b.usd])), slot = W / bins.length, bw = 34;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img"><line x1="0" x2="${W}" y1="${base}" y2="${base}" stroke="${LINE}"/>${bins.map((b, i) => {
    const c = slot * (i + 0.5);
    return [[b.n, c - bw - 1, INK3], [b.usd, c + 1, INK]].map(([v, x, f]) => { const h = ((base - 20) * (v as number)) / max; return `<rect x="${x}" y="${base - h}" width="${bw}" height="${h}" fill="${f}"/><text x="${(x as number) + bw / 2}" y="${base - h - 5}" text-anchor="middle" class="val">${(100 * (v as number)).toFixed(0)}%</text>`; }).join("") + `<text x="${c}" y="${H - 5}" text-anchor="middle" class="lbl">${b.label}</text>`;
  }).join("")}</svg>`;
}

function weeklyChart(o: Outcomes, coverage: Map<string, number> = new Map()): string {
  const weeks = Object.keys(o.weekly).sort();
  if (!weeks.length) return "";
  const W = 960, H = 340, left = 30, bw = Math.min(90, (W - left) / weeks.length - 30), gap = (W - left - weeks.length * bw) / weeks.length;
  const tot = (w: string) => Object.values(o.weekly[w]).reduce((a, v) => a + (v ?? 0), 0);
  const notMerged = (w: string) => Object.entries(o.weekly[w]).filter(([k]) => !k.endsWith(":merged")).reduce((a, [, v]) => a + (v ?? 0), 0);
  const max = Math.max(...weeks.map(tot)), sy = (v: number) => ((H - 60) * v) / max;
  return `<svg viewBox="0 0 ${W} ${H + 30}" width="${W}" height="${H + 30}" role="img"><line x1="${left}" x2="${W}" y1="${H}" y2="${H}" stroke="${LINE}"/>${weeks.map((w, i) => {
    const x = left + i * (bw + gap) + gap / 2, t = tot(w), nm = notMerged(w), m = o.mergedByWeek[w] ?? 0;
    return `<rect x="${x}" y="${H - sy(t)}" width="${bw}" height="${sy(t - nm)}" fill="${INK}"/><rect x="${x}" y="${H - sy(nm)}" width="${bw}" height="${sy(nm)}" fill="${VER}"/>
      <text x="${x + bw / 2}" y="${H - sy(t) - 39}" text-anchor="middle" class="val">${usd(t)}</text>
      <text x="${x + bw / 2}" y="${H - sy(t) - 24}" text-anchor="middle" class="lbl">${n0(m)} merged</text>
      <text x="${x + bw / 2}" y="${H - sy(t) - 9}" text-anchor="middle" class="lbl">${m && (coverage.get(w) ?? 1) >= 0.6 ? usd(t / m) + "/PR" : "–"}</text>
      <text x="${x + bw / 2}" y="${H + 20}" text-anchor="middle" class="lbl">${short(w)}</text>`;
  }).join("")}</svg>`;
}

function trendChart(rows: { week: string; n: number; p50: number; p90: number; p99: number }[], incidents: Map<string, string> = new Map()): string {
  if (rows.length < 2) return "";
  const W = 960, H = 330, left = 60, right = 120, max = Math.max(...rows.map((r) => r.p99)) * 1.08;
  const x = (i: number) => left + (i * (W - left - right)) / (rows.length - 1), y = (v: number) => H - (H - 44) * v / max;
  // End-of-line labels stay at least 14 px apart, from the lowest line up.
  const last = rows[rows.length - 1], y50 = y(last.p50) + 4, y90 = Math.min(y(last.p90) + 4, y50 - 14);
  const labelY = { p50: y50, p90: y90, p99: Math.min(y(last.p99) + 4, y90 - 14) };
  const line = (k: "p50" | "p90" | "p99", color: string, width: number) => `<polyline fill="none" stroke="${color}" stroke-width="${width}" points="${rows.map((r, i) => `${x(i)},${y(r[k])}`).join(" ")}"/>` +
    rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(r[k])}" r="3.5" fill="${color}"/>${k === "p99" ? "" : `<text x="${x(i)}" y="${y(r[k]) + (k === "p50" ? 17 : -9)}" text-anchor="middle" class="lbl" stroke="${IVORY}" stroke-width="3" paint-order="stroke">${Math.round(r[k])}</text>`}`).join("") +
    `<text x="${x(rows.length - 1) + 10}" y="${labelY[k]}" class="val">${k.toUpperCase()} ${usd(rows[rows.length - 1][k], 2)}</text>`;
  const ticks = [0, max / 2, max].map((v) => `<line x1="${left}" x2="${W - right}" y1="${y(v)}" y2="${y(v)}" stroke="${LINE}"/><text x="${left - 8}" y="${y(v) + 4}" text-anchor="end" class="lbl">${Math.round(v)}</text>`).join("");
  const half = Math.min(26, (W - left - right) / (rows.length - 1) / 2);
  // One label per run of consecutive incident weeks, so labels never overlap.
  const bands = rows.map((r, i) => incidents.has(r.week) ? `<rect x="${x(i) - half}" y="26" width="${2 * half}" height="${H - 26}" fill="${VER}" opacity="0.08"/>${i && incidents.has(rows[i - 1].week) ? "" : (() => { const t = rows.length > 8 ? "CI incident" : incidents.get(r.week)!, w = t.length * 6.2, edge = x(i) - w / 2 < 0 ? "start" : x(i) + w / 2 > W ? "end" : "middle";
          return `<text x="${edge === "start" ? x(i) - half : edge === "end" ? x(i) + half : x(i)}" y="16" text-anchor="${edge}" class="lbl" style="fill:${VER}">${esc(t)}</text>`; })()}` : "").join("");
  return `<svg viewBox="0 0 ${W} ${H + 52}" width="${W}" height="${H + 52}" role="img" aria-label="Cost per merged change by week: P50, P90 and P99">${bands}${ticks}
    ${line("p99", INK3, 1.5)}${line("p90", INK2, 2)}${line("p50", VER, 2.5)}
    ${rows.map((r, i) => `<text x="${x(i)}" y="${H + 32}" text-anchor="middle" class="lbl">${short(r.week)}</text>${rows.length > 8 ? "" : `<text x="${x(i)}" y="${H + 47}" text-anchor="middle" class="lbl">${n0(r.n)} merged</text>`}`).join("")}</svg>`;
}

function table(head: string[], rows: (string | number)[][], right: number[] = []): string {
  return `<table><tr>${head.map((h, i) => `<th${right.includes(i) ? ' class="r"' : ""}>${esc(h)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c, i) => `<td${right.includes(i) ? ' class="r"' : ""}>${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`;
}

export const FLOW_COLORS: Record<string, string> = { Merged: INK, "Still open": INK2, "Closed or reverted": VER, "No pull request": INK3 };
/** Agent spend from what it paid for to how it ended. */
export function spendFlows(o: Outcomes): Flow[] {
  const b = o.buckets, out: Flow[] = [];
  for (const [k, from] of [["direct", "Direct work"], ["coord", "Coordination"]] as const) {
    const v = (x: string) => (b as Record<string, number | undefined>)[`${k}:${x}`] ?? 0;
    out.push({ from, to: "Merged", v: v("merged") }, { from, to: "Still open", v: v("open") }, { from, to: "Closed or reverted", v: v("closed") + v("reverted") });
  }
  out.push({ from: "Direct work", to: "No pull request", v: sumOf(o, "unattr:") }, { from: "Coordination", to: "No pull request", v: b["coord:unallocated"] ?? 0 });
  return out;
}

/** Median and P90 per value of a dimension, for a range chart. */
function dimRows(changes: ChangeDetail[], by: string, teams: Teams) {
  const key = dimension(by, teams), g = new Map<string, ChangeDetail[]>();
  for (const c of changes) (g.get(key(c)) ?? g.set(key(c), []).get(key(c))!).push(c);
  const rows = [...g.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 7);
  const costs = (cs: ChangeDetail[]) => cs.map((c) => c.agent_usd).filter((v) => v > 0);
  return { name: by[0].toUpperCase() + by.slice(1).replace(/:$/, ""), rows: rows.filter(([, cs]) => costs(cs).length >= 5).slice(0, 4).map(([k, cs]) => ({ label: k, note: `${n0(cs.length)} changes`, a: q(costs(cs), 0.5), b: q(costs(cs), 0.9) })) };
}

export type HtmlReportOpts = { from: string; to: string; prices: string; fleet?: FleetPeriod[]; classes?: RunnerClass[]; hosts?: HostSpec[]; savings?: SavingsConfig; teams?: Teams; title?: string; dimensions?: string[]; months?: number };

export function htmlReport(db: DatabaseSync, repo: string, o: HtmlReportOpts): string {
  const name = repo.split("/")[1];
  // Zero agent spend is a real result (empty ledger, or a period with no priced calls).
  // Only a missing attribution table means `attribute` has never run.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='call_attr'").get()) {
    throw new Error("No attribution yet. Run `yamazumi collect --repo owner/name` and `yamazumi attribute --repo owner/name` first.");
  }
  const out = outcomes(db, repo, o.prices, o.from, o.to);
  const T = out.total;
  const merged = sumOf(out, ":merged"), open = sumOf(out, ":open"), closed = sumOf(out, ":closed"), reverted = sumOf(out, ":reverted");
  const noPr = sumOf(out, "unattr:") + (out.buckets["coord:unallocated"] ?? 0);
  const direct = sumOf(out, "direct:");
  const notDelivered = T - merged;
  const b = out.buckets;
  const opened = Object.values(out.opened).reduce((a, v) => a + v, 0);

  // Merge queue
  const qr = Object.fromEntries((db.prepare(`SELECT lower(detail) d, count(*) n FROM pr_events WHERE repo=? AND kind='RemovedFromMergeQueueEvent' AND at>=? AND at<? GROUP BY 1`).all(repo, o.from, o.to) as any[]).map((r) => [r.d, r.n]));
  const adds = (db.prepare("SELECT count(*) n FROM pr_events WHERE repo=? AND kind='AddedToMergeQueueEvent' AND at>=? AND at<?").get(repo, o.from, o.to) as any).n as number;
  const qWeeks = db.prepare(`SELECT date(at, 'weekday 0', '-6 days') w, sum(kind='AddedToMergeQueueEvent') adds,
      sum(kind='RemovedFromMergeQueueEvent' AND lower(detail)='merged') merged, sum(kind='RemovedFromMergeQueueEvent' AND lower(detail)='manual') manual,
      sum(kind='RemovedFromMergeQueueEvent' AND lower(detail) IN ('failed_checks','checks_timed_out')) failed
    FROM pr_events WHERE repo=? AND at>=? AND at<? GROUP BY 1 ORDER BY 1`).all(repo, o.from, o.to) as any[];

  // CI
  const runs = (db.prepare("SELECT count(*) n FROM ci_runs WHERE repo=? AND created_at>=? AND created_at<? AND status='completed'").get(repo, o.from, o.to) as any).n as number;
  const sampled = (db.prepare("SELECT count(*) n FROM ci_runs WHERE repo=? AND created_at>=? AND created_at<? AND jobs_sampled=1").get(repo, o.from, o.to) as any).n as number;
  const scale = sampled ? runs / sampled : 0;
  const prState = new Map((db.prepare("SELECT number, merged_at IS NOT NULL m FROM prs WHERE repo=?").all(repo) as any[]).map((p) => [p.number, p.m]));
  const ciB: Record<string, number> = {}, { scaleOf } = sampleScale(db, repo, o.from, o.to);
  for (const r of db.prepare(`SELECT r.pr_number n, r.conclusion c, r.workflow w, substr(r.created_at, 1, 10) d, sum(max(0, (julianday(j.completed_at) - julianday(j.started_at)) * 24)) h
      FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? AND r.created_at>=? AND r.created_at<? AND r.status='completed'
        AND NOT (j.hosted = 0 AND coalesce(j.runner_name, '') = '') GROUP BY 1, 2, 3, 4`).all(repo, o.from, o.to) as any[]) {
    const k = r.c === "cancelled" ? "Cancelled runs" : r.c === "failure" ? "Failed runs" : r.n == null ? "Succeeded, no PR" : prState.get(r.n) ? "Succeeded, PR merged" : "Succeeded, PR not merged";
    ciB[k] = (ciB[k] ?? 0) + (r.h ?? 0) * scaleOf(r.w, r.d);
  }
  const ciTot = Object.values(ciB).reduce((a, v) => a + v, 0);
  const waits = (db.prepare(`SELECT max(0, (julianday(j.started_at) - julianday(j.created_at)) * 1440) v FROM ci_jobs j JOIN ci_runs r USING(repo, run_id)
    WHERE j.repo=? AND j.hosted=0 AND j.started_at IS NOT NULL AND r.created_at>=? AND r.created_at<?`).all(repo, o.from, o.to) as any[]).map((r) => r.v as number);
  const fleetDays = (o.fleet ?? []).reduce((acc, p) => {
    for (let t = Date.parse(o.from); t < Date.parse(o.to); t += 864e5) { const d = new Date(t).toISOString().slice(0, 10); if (d >= p.from && (!p.to || d < p.to)) acc.usd += (p.usd_month * 12) / 365; }
    return acc;
  }, { usd: 0 });

  // Path to production
  const prod = db.prepare(`SELECT sum(head_ref LIKE 'hotfix/%') hotfixes,
      sum(head_ref LIKE 'release/%' OR head_ref IN (SELECT DISTINCT base_ref FROM prs WHERE repo=? AND base_ref IS NOT NULL)) promotions
    FROM prs WHERE repo=? AND merged_at>=? AND merged_at<?`).get(repo, repo, o.from, o.to) as any;

  // Per change
  let changes: ChangeDetail[] = [];
  try { changes = changeDetails(db, repo, o.prices, { from: o.from, to: o.to, fleet: o.fleet, classes: o.classes }).filter((c) => c.status !== "discarded"); } catch { /* no attribution */ }
  const dims = (o.dimensions ?? ["tier", "executor", "size"]).filter((d) => { try { const k = dimension(d, o.teams); return new Set(changes.map(k)).size > 1; } catch { return false; } });

  const head = (k: string, n: number) => `<header><span>${esc(k)}</span><span>${String(n).padStart(2, "0")}</span></header>`;
  const kpi = (k: string, v: string, n = "") => `<div class="kpi"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div>${n ? `<div class="n">${esc(n)}</div>` : ""}</div>`;
  const keyList = (ps: { label: string; v: number; c: string }[], total: number, unit = "") => `<div class="key">${ps.filter((p) => p.v > 0).map((p) => `<div><i style="background:${p.c}"></i><b>${pct(p.v, total)}</b> ${esc(p.label)}<span>${n0(p.v)}${unit}</span></div>`).join("")}</div>`;
  const pages: string[] = [];
  let num = 1;
  const page = (kicker: string, title: string, body: string) => pages.push(`<section class="page">${head(kicker, ++num)}<h1>${esc(title)}</h1>${body}</section>`);
  const lastDay = new Date(Date.parse(o.to) - 864e5).toISOString();

  const findings: string[] = [`<div class="find"><b>${pct(notDelivered, T)} of agent spend did not go into a merged change</b>${usd(notDelivered)}: open PRs ${usd(open)}, closed without merging ${usd(closed)}${reverted ? `, reverted ${usd(reverted)}` : ""}, and work with no PR ${usd(noPr)}.</div>`];
  const withData = changes.filter((c) => c.agent_usd > 0).length;
  if (changes.length && withData / changes.length < 0.8) {
    const firstWeek = weeklyPercentiles(changes).find((w) => w.coverage >= 0.6)?.week;
    findings.unshift(`<div class="find"><b>Agent data covers ${pct(withData, changes.length)} of merged changes</b>Session logs for part of the period are gone, so cost per merged change here understates the real cost.${firstWeek ? ` Coverage is complete from the week of ${short(firstWeek)}; read cost from there on.` : ""}</div>`);
  }
  if (adds) findings.push(`<div class="find"><b>${n0(adds)} merge-queue entries produced ${n0(qr.merged ?? 0)} merges</b>${n0(adds - (qr.merged ?? 0))} entries left without merging; ${n0(qr.manual ?? 0)} were removed by hand.</div>`);
  if (ciTot) findings.push(`<div class="find"><b>${pct((ciB["Cancelled runs"] ?? 0) + (ciB["Failed runs"] ?? 0), ciTot)} of CI runner time went to runs that failed or were cancelled</b>${n0(ciTot * 60)} runner minutes across ${n0(runs)} workflow runs.</div>`);

  page("Summary", "Where did the change stop?", `<div class="row"><div class="col">
     <div class="k">Cost per merged change, fully loaded</div><div class="big">${usd(T / Math.max(out.merged, 1), 2)}</div>
     <p>${usd(T)} of agent work (API-equivalent) divided by ${n0(out.merged)} merged pull requests. Direct work is ${usd(direct / Math.max(out.merged, 1), 2)} of that; the rest is coordination and work that did not merge.</p>
    </div><div class="col">${findings.join("")}</div></div>
    <div class="kpis">${kpi("Pull requests opened", n0(opened), `${n0(out.opened.merged + out.opened.reverted)} merged · ${n0(out.opened.closed)} closed · ${n0(out.opened.open)} open`)}
     ${kpi("Overhead", (T / Math.max(direct, 1e-9)).toFixed(2) + "×", "total ÷ direct spend")}
     ${adds ? kpi("Merge-queue yield", ((qr.merged ?? 0) / adds).toFixed(2), "merges ÷ entries") : ""}
     ${ciTot ? kpi("CI runner minutes", n0(ciTot * 60), n0(runs) + " workflow runs") : ""}
     ${prod?.promotions ? kpi("Promotions", n0(prod.promotions), n0(prod.hotfixes ?? 0) + " hotfixes") : ""}</div>`);

  page("All work, not only what merged", "Where the agent spend went", `<p class="lead">Each call is charged to the pull request it served and grouped by what happened to that PR. Calls with no PR keep their own group; nothing is dropped.</p>
    ${flowSvg(spendFlows(out), FLOW_COLORS, { w: 960, h: 330 })}
    <p style="margin-top:5mm;max-width:190mm">Direct is work on the change itself; coordination is the sessions that plan, dispatch and review. Closed PRs took ${pct(closed, T)} of spend${out.closedMedianHours != null ? ` and lived a median of ${Math.round(out.closedMedianHours)} hours` : ""}. Open PRs hold ${usd(open)}: it may still merge, so it is not waste yet.</p>`);

  page("By week", "Spend and merged changes, week by week", `<p class="lead">Indigo is work that merged; vermilion is work that did not (open, closed, reverted or no PR). Above each bar: PRs merged that week and spend per merged PR. The first and last weeks can be partial; "–" marks weeks with agent data for under 60% of merged changes.</p>${weeklyChart(out, new Map(weeklyPercentiles(changes).map((w) => [w.week, w.coverage])))}`);

  if (changes.length) page("Cost per change", "What one change costs", `<p class="lead wide">Agent cost per merged or pending change (direct plus allocated coordination). Median ${usd(q(changes.map((c) => c.agent_usd), 0.5), 2)}, P90 ${usd(q(changes.map((c) => c.agent_usd), 0.9), 2)}; the most expensive 10% of changes account for ${pct([...changes].sort((a, b) => b.agent_usd - a.agent_usd).slice(0, Math.ceil(changes.length / 10)).reduce((s, c) => s + c.agent_usd, 0), changes.reduce((s, c) => s + c.agent_usd, 0))} of the spend.</p>
    ${(() => { const g = dims.slice(0, 3).map((d) => dimRows(changes, d, o.teams ?? {})).filter((x) => x.rows.length); return g.length ? `<div class="legend"><span><i style="background:${VER};border-radius:50%"></i>Median change</span><span><i style="background:${INK};border-radius:50%"></i>One in ten costs more than this (P90)</span><span>Changes with agent data; logarithmic scale</span></div>${rangeSvg(g, { w: 960 })}` : ""; })()}
    ${""}`);

  if (withData >= 20) page("Cost per change", "Many cheap changes, few expensive ones", `<div><div class="legend"><span><i style="background:${INK3}"></i>Share of changes</span><span><i style="background:${INK}"></i>Share of spend</span><span>By agent cost per change, in USD; changes without agent data left out</span></div>${costSpread(changes.map((c) => c.agent_usd).filter((v) => v > 0), 970, 380)}</div>`);

  const trend = weeklyPercentiles(changes);
  // CI incidents: weeks where the failed-run share is at least twice the typical week and >= 20%.
  const ciWeeks = weeklyCiFailure(db, repo, o.from, o.to);
  const rates = [...ciWeeks.values()].map((v) => v.failed / Math.max(v.runs, 1)).sort((a, b) => a - b);
  const typical = rates.length ? rates[rates.length >> 1] : 0;
  const incidents = new Map<string, string>();
  for (const [w, v] of ciWeeks) { const rate = v.failed / Math.max(v.runs, 1); if (rate >= 0.2 && rate >= 2 * typical) incidents.set(w, `CI: ${Math.round(rate * 100)}% failed${v.topWorkflow ? " (" + v.topWorkflow + ")" : ""}`); }
  // Weeks where most merged changes have no agent spend at all are missing data, not cheap work.
  const covered = trend.filter((w) => w.coverage >= 0.6), gaps = trend.length - covered.length;
  if (trend.length >= 2) page("Over time", "Cost per merged change, week by week", `<p class="lead wide">Percentiles of agent cost per merged change, by the week it merged: P50 is the typical change, P90 and P99 the expensive tail; averages hide the tail, so they are not shown.${incidents.size ? " Shaded weeks had a CI incident (at least twice the usual share of failed runs): changes caught in it wait, re-enter the queue and need extra agent sessions, so the tail rises that week and the next." : ""}${gaps ? ` ${gaps} week${gaps > 1 ? "s" : ""} with agent data for under 60% of merged changes ${gaps > 1 ? "are" : "is"} left out (session logs gone), not shown as cheap.` : ""}</p>
    ${trendChart(covered, incidents)}
`);

  // Month by month: the last few calendar months to the report's end, with agent-data coverage.
  if ((o.months ?? 3) >= 2) {
    let tl: ReturnType<typeof timelineRows> = { rows: [], months: [] };
    try { tl = timelineRows(db, repo, o.prices, { months: o.months ?? 3, until: o.to, fleet: o.fleet, classes: o.classes }); } catch { /* no data */ }
    const mr = tl.rows;
    if (mr.length >= 2) {
      const t = monthTable(mr), low = mr.filter((r) => r.coverage != null && r.coverage < 0.6);
      const shown = ["mergedPerDay", "leadP50h", "queueYield", "perMergedUsd", "p90Usd", "notMergedShare", "ciFailedShare", "ciPerMergedUsd"]
        .map((k) => TIMELINE_METRICS.find((m) => m.key === k)!).filter((m) => tl.months.some((x) => x.values[m.key] != null)).slice(0, 6);
      const good = tl.months.filter((m) => m.coverage == null || m.coverage >= 0.6), [pm, nm] = good.slice(-2);
      if (nm && pm) {
        const moves = shiftRows(pm, nm), mn = (m: TimelineMonth) => new Date(m.from + "T00:00:00Z").toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
        const up = moves.filter((x) => (x.now / x.was > 1.03 && x.better === "up") || (x.now / x.was < 0.97 && x.better === "down")).length;
        page("What changed", `${mn(pm)} to ${mn(nm)}: ${up} of ${moves.length} improved`, `<p class="lead wide">Bar length is how many times each measure moved, on the same scale for all; to the right is better.${nm.partial ? ` ${mn(nm)} is not finished.` : ""} The kind of work also changed between periods, so this shows what happened, not why.</p>${shiftSvg(moves, { w: 960, was: mn(pm), now: mn(nm) })}`);
      }
      const pts = weekPath(tl.months);
      if (pts.length >= 3) page("Output and cost", "More merged, and what each one cost", `<p class="lead wide">Each point is a week, joined in order. Moving right is more merged pull requests per day; moving down is less agent spend per merged change. The red point is the latest week${pts.some((x) => x.partial) ? "; hollow points are weeks that are not finished or are cut by the month" : ""}.</p>${pathSvg(pts, { w: 960, h: 410, x: "merged per day", y: "Agent spend per merged change" })}`);
      const byDay: Record<string, number> = {};
      for (const d of db.prepare("SELECT substr(merged_at, 1, 10) d, count(*) n FROM prs WHERE repo=? AND merged_at>=? AND merged_at<? GROUP BY 1").all(repo, o.from, o.to) as any[]) byDay[d.d] = d.n;
      const best = Object.entries(byDay).sort((x, y) => y[1] - x[1])[0];
      if (best) page("Every day", `${n0(Object.values(byDay).reduce((x, y) => x + y, 0))} merged pull requests, day by day`, `<p class="lead wide">One square per day; darker means more merged. The busiest day was ${short(best[0])}, with ${n0(best[1])}.</p><div class="wf">${calendarSvg(byDay, o.from.slice(0, 10), o.to.slice(0, 10), { w: 690, cell: 46, unit: "merged" })}<div>${tl.months.map((m) => `<div class="kpi" style="margin-bottom:5mm"><div class="k">${new Date(m.from + "T00:00:00Z").toLocaleDateString("en-US", { month: "long", timeZone: "UTC" })}</div><div class="v">${m.values.mergedPerDay?.toFixed(1) ?? "–"}</div><div class="n">merged per day${m.partial ? ", so far" : ""}</div></div>`).join("")}</div></div>`);
      page("Months and weeks", "Each month, and the weeks inside it", `<div class="legend"><span><i style="background:#E4E3DA;border-top:1.5px solid #8A8FB0"></i>The month</span><span><i style="background:${INK}"></i>Each week in it, labelled by its first day</span><span><i style="background:${INK};opacity:.62"></i>Week not finished</span><span>– no data</span></div>
        <div class="panels">${shown.map((m) => `<div><h2>${esc(m.label)}</h2><p>${m.better === "up" ? "Higher" : "Lower"} is better</p>${panelSvg(m, tl.months, { w: 300, h: 168 })}</div>`).join("")}</div>`);
      page("Month by month", "How the last months compare", `<p class="lead wide">Calendar months; the last one runs to the report's end. Compare rates (per day, per merged change, shares, percentiles) rather than totals when a month is partial.${low.length ? ` <b>${low.map((r) => r.month).join(", ")}</b>: agent session logs for that period are no longer on disk (coverage under 60%), so read delivery and CI there, not agent cost.` : ""}</p>
        <div class="compact months">${table(["Metric", ...t.head], t.body, t.head.map((_, k) => k + 1))}</div>
        <p style="margin-top:3mm;font-size:9pt">Agent data coverage: share of merged changes with any attributed agent spend. CI "partial": runs were not collected for every day of that month.</p>`);
    }
  }

  if (changes.length) {
    const top = [...changes].filter((c) => c.status !== "discarded").sort((a, b) => b.agent_usd - a.agent_usd).slice(0, 8);
    const why = top.map((c) => { try { return explainChange(db, repo, c.number, o.prices, { periods: o.fleet, classes: o.classes }); } catch { return null; } });
    page("Outliers", "The most expensive merged changes, and why", `<table class="out"><tr><th>Change</th><th>What it was</th><th>Rigor</th><th class="r">Agent USD</th><th class="r">CI USD</th><th>Why it cost more</th></tr>
      ${top.map((c, i) => { const e = why[i]; return `<tr><td>#${c.number}</td><td>${esc((e?.title ?? "").replace(/^\[[A-Z]+\]\s*-[A-Z-]+-\s*/, "").slice(0, 70))}</td>
        <td>${esc([c.tier ? "Tier " + c.tier : "", e?.priority ?? "", e?.area ?? ""].filter(Boolean).join(" · "))}</td><td class="r">${usd(c.agent_usd)}<div class="dbar" style="width:${top[0].agent_usd ? ((100 * c.agent_usd) / top[0].agent_usd).toFixed(0) : 0}%"></div></td><td class="r">${e?.ciUsd != null ? usd(e.ciUsd, 2) : "–"}</td>
        <td>${esc((e?.drivers ?? []).map((d) => d.replace(/:.*$/, "").replace(/\.$/, "")).join("; "))}</td></tr>`; }).join("")}</table>
      <p class="lead" style="margin-top:4mm">Coordination is the share of orchestrating and coordinating sessions allocated to the change by how much attention they gave it. Run <i>yamazumi explain --pr N</i> for the sessions and token mix behind each row.</p>`);
  }

  if (adds) page("Merge queue", `${pct(adds - (qr.merged ?? 0), adds)} of queue entries left without merging`, `<div class="row"><div class="col">${(() => { const ps = [
      { label: "Merged", v: qr.merged ?? 0, c: INK }, { label: "Removed by hand", v: qr.manual ?? 0, c: VER },
      { label: "Failed or timed out", v: (qr.failed_checks ?? 0) + (qr.checks_timed_out ?? 0), c: INK2 }, { label: "Conflict, other, or still queued", v: Math.max(0, adds - (qr.merged ?? 0) - (qr.manual ?? 0) - (qr.failed_checks ?? 0) - (qr.checks_timed_out ?? 0)), c: INK3 }];
      return `<div class="wf">${waffleSvg(ps, { cell: 16 })}${keyList(ps, adds)}</div>`; })()}</div>
    <div class="col"><p>Each square is one percent of ${n0(adds)} entries.</p>
    ${(() => { const h = queueHealth(db, repo, o.from, o.to); return h.groups ? `<div class="kpis flat" style="margin-top:6mm">${kpi("Groups built per merge", h.groupsPerMerge?.toFixed(1) ?? "–", `${n0(h.groups)} merge groups`)}${kpi("Groups restarted", pct(h.cancelledShare ?? 0, 1), "had a cancelled run")}${kpi("Green group", h.greenP50 != null ? h.greenP50.toFixed(0) + " min" : "–", h.greenP90 != null ? "P90 " + h.greenP90.toFixed(0) + " min" : "")}</div>` : ""; })()}</div></div>
    <div style="margin-top:4mm"><h2>Entries per week, by how they ended</h2><div class="legend"><span><i style="background:${INK}"></i>Merged</span><span><i style="background:${VER}"></i>Removed by hand</span><span><i style="background:${INK2}"></i>Failed or timed out</span><span><i style="background:${INK3}"></i>Conflict, other, or still queued</span></div>
    ${stackedWeeks(qWeeks.slice(Math.max(0, qWeeks.findIndex((w) => w.adds))).map((w) => ({ label: short(w.w), parts: [w.merged ?? 0, w.manual ?? 0, w.failed ?? 0, Math.max(0, w.adds - w.merged - w.manual - w.failed)] })), [INK, VER, INK2, INK3])}</div>`);

  if (ciTot) page("CI", "Where the runner minutes went", `<div class="row"><div class="col">${(() => { const col: Record<string, string> = { "Succeeded, PR merged": INK, "Succeeded, no PR": INK2, "Succeeded, PR not merged": INK3, "Failed runs": "#F6A48F", "Cancelled runs": VER }, ps = Object.keys(col).filter((k) => ciB[k]).map((k) => ({ label: k, v: ciB[k] * 60, c: col[k] }));
      return `<div class="wf">${waffleSvg(ps, { cell: 26 })}${keyList(ps, ciTot * 60, " min")}</div>`; })()}
     <p style="margin-top:5mm">Each square is one percent of ${n0(ciTot * 60)} runner minutes, estimated from the jobs of 1 in ${Math.round(scale)} runs (${n0(runs)} runs).</p></div>
    <div class="col narrow"><div class="kpis flat">${kpi("Runner wait, P50", (q(waits, 0.5) || 0).toFixed(0) + " min")}${kpi("P90", (q(waits, 0.9) || 0).toFixed(0) + " min")}${kpi("P99", (q(waits, 0.99) || 0).toFixed(0) + " min")}</div>
     ${fleetDays.usd ? `<h2>Fleet cost</h2><p>The self-hosted fleet cost ${usd(fleetDays.usd)} in the days its price is known. With a fixed-price fleet, wasted runs raise the wait for every other job, not the bill.</p>` : ""}</div></div>`);
  const ciModel = runs ? ciCost(db, repo, o.from, o.to, { periods: o.fleet, classes: o.classes }) : null;
  if (ciModel && ciModel.byWeek.length) {
    const tot = ciModel.byWeek.reduce((a, r) => ({ runs: a.runs + r.runs, wall: a.wall + r.wallHours, runner: a.runner + r.runnerHours, cpu: a.cpu + r.cpuHours, hosted: a.hosted + r.hostedUsd, provider: a.provider + r.providerUsd, self: a.self + r.selfHostedUsd, waste: a.waste + r.failedUsd + r.cancelledUsd, unpriced: a.unpriced + r.unpricedHours }),
      { runs: 0, wall: 0, runner: 0, cpu: 0, hosted: 0, provider: 0, self: 0, waste: 0, unpriced: 0 });
    const billed = db.prepare(`SELECT sum(gross_usd) g, sum(net_usd) n FROM billing_usage WHERE repo = ? AND product = 'actions' AND sku LIKE 'Actions %' AND sku <> 'Actions storage' AND month BETWEEN substr(?, 1, 7) AND substr(?, 1, 7)`).get(name, o.from, lastDay) as any;
    page("CI cost", "What CI cost, in time and money", `<div class="kpis flat">${kpi("Wall-clock minutes", n0(tot.wall * 60), "run start to finish, waits included")}${kpi("Runner minutes", n0(tot.runner * 60), `${((tot.runner * 60) / Math.max(tot.runs, 1)).toFixed(1)} per run on average`)}${kpi("CPU minutes", n0(tot.cpu * 60), "runner time × vCPUs")}${kpi("CI USD", usd(tot.hosted + tot.provider + tot.self), [`GitHub ${usd(tot.hosted)}`, tot.provider ? `providers ${usd(tot.provider)}` : "", `self-hosted ${usd(tot.self)}`].filter(Boolean).join(" · "))}${kpi("Failed or cancelled", usd(tot.waste), pct(tot.waste, tot.hosted + tot.provider + tot.self) + " of CI cost")}</div>
      <h2 style="margin-top:4mm">Runner minutes per week</h2>${stackedWeeks(ciModel.byWeek.slice(-14).map((r) => ({ label: short(r.key), parts: [r.runnerHours * 60] })), [INK], 970, 135)}
      <div class="row"><div class="col"><h2 style="margin-top:3mm">Minutes by runner</h2>${hbar(ciModel.byClass.slice(0, 5).map((r) => ({ label: r.key, v: r.runnerHours * 60, c: INK })), (v) => n0(v), 460)}</div>
      <div class="col">      <p style="margin-top:3mm;font-size:9pt">GitHub-hosted jobs at list price per minute, each rounded up to a whole minute${billed?.g ? `; GitHub's billing for the same months: ${usd(billed.g, 2)} list, ${usd(billed.n ?? 0, 2)} billed after included minutes` : ""}. Self-hosted: ${ciModel.fleetUsd ? `the fleet's ${usd(ciModel.fleetUsd)} spread over CPU minutes` : "no fleet price declared"}${ciModel.idleUsd != null ? `, ${usd(ciModel.idleUsd)} idle capacity, ${(100 * (ciModel.cpuUtilization ?? 0)).toFixed(0)}% CPU utilization` : ""}.${ciModel.assumed ? " Runner vCPUs are defaults; declare runner classes for exact CPU minutes." : ""}${tot.unpriced ? ` ${n0(tot.unpriced * 60)} runner minutes on third-party runners have no price yet; declare their class price.` : ""} Third-party runner providers bill separately from GitHub.</p></div></div>`);
  }

  const fleetReports = runs && o.savings ? fleetSavings(db, repo, o.from, o.to, o.savings) : [];
  const fleet = fleetReports.map((r) => r.result).filter((s): s is Savings => !!s);
  const missingHosts = fleetReports.filter((r) => !r.result).map((r) => r.host);
  if (missingHosts.length) page("CI savings coverage", "Some declared hosts have no sampled jobs", `<p class="lead">These hosts are declared in ci-fleet.json and stay listed. A missing total is not zero: ${missingHosts.map(esc).join(", ")} had no sampled jobs in this window.</p>`);
  for (const sv of fleet) {
    const x = (v: number) => (v / sv.ownUsd).toFixed(0) + "×", month = 365 / 12 / sv.days;
    const note = (v: number) => `${usd(v)}, ${x(v)} as much`;
    const hostBit = fleet.length > 1 ? ` · ${esc(sv.host)}` : "";
    const sizes = [...sv.classes.reduce((a, c) => a.set(c.github, (a.get(c.github) ?? 0) + c.githubUsd), new Map<string, number>())]; // classes come largest first
    page("CI savings" + hostBit, `Our CI server cost ${usd(sv.ownUsd)}; GitHub would have charged ${usd(sv.sameSize)}`, `<p class="lead wide">Each square is ${usd(sv.ownUsd)}: what ${esc(sv.host)}, a server of ${sv.vcpus} vCPUs, cost from ${short(sv.from)} to ${short(new Date(Date.parse(sv.to) - 864e5).toISOString())}, at ${usd(sv.usdMonth)} a month. The other rows are GitHub's Linux x64 list price for the same ${n0(sv.jobs)} jobs and ${n0(sv.minutes)} minutes, each job on a runner with the same vCPUs.</p>
      ${blocksSvg([{ label: "Our server", v: sv.ownUsd, note: usd(sv.ownUsd) }, { label: "GitHub, same sizes", v: sv.sameSize, note: note(sv.sameSize) }, ...sizes.map(([name, v]) => ({ label: `of which ${name}`, v, note: note(v) }))], { w: 960 })}
      <h2 style="margin-top:3mm">Added up day by day</h2>${gapSvg(sv.byDay.map((t) => ({ d: t.d, low: t.own, high: t.sameSize })), { w: 960, h: 120, low: "our server", high: "GitHub" })}`);
    page("CI price per minute" + hostBit, "What a thousand minutes cost on each runner", `<div class="row"><div class="col">
      <div class="legend"><span><i style="background:${VER};border-radius:50%"></i>Our server</span><span><i style="background:${INK};border-radius:50%"></i>GitHub, same size</span><span>Logarithmic scale</span></div>${rangeSvg([{ name: "", rows: sv.classes.map((c) => ({ label: c.key, note: `${c.vcpus} vCPU${c.memGb ? `, ${c.memGb} GB` : ""}`, a: c.usdPerMinEffective * 1000, b: c.githubUsdPerMin * 1000 })) }], { w: 960 })}</div></div>
      <div class="kpis">${kpi("Saved per month", usd((sv.sameSize - sv.ownUsd) * month), "same vCPUs, at this pace")}${kpi("Against our cost", x(sv.sameSize), "GitHub, same vCPUs")}${kpi("Server assigned", (100 * sv.used).toFixed(0) + "%", "of its vCPU time; limits overlap")}</div>
      <div class="compact" style="margin-top:4mm">${table(["Runner", "Count", "Share of server", "Minutes", "Job P50 / avg", "Ours per min, by share", "Ours per min, effective", "GitHub per min", "Our cost", "GitHub cost"], sv.classes.map((c) => [c.key, n0(c.runners), (100 * c.share).toFixed(1) + "%", n0(c.minutes), `${c.p50JobMin.toFixed(1)} / ${c.avgJobMin.toFixed(1)} min`, usd(c.usdPerMinFull, 5), usd(c.usdPerMinEffective, 5), usd(c.githubUsdPerMin, 3), usd(c.ownUsd, 2), usd(c.githubUsd)]), [1, 2, 3, 4, 5, 6, 7, 8, 9])}</div>
      <p style="margin-top:3mm;font-size:8.5pt">An estimate, not a bill: jobs come from ${n0(sv.sampledRuns)} sampled runs (${sv.margin == null ? "insufficient sample for margin" : `±${usd(sv.margin)}, approximate 95%`}), each rounded up to a whole minute, and are assumed to take as long on GitHub. Some ran on a larger runner than they asked for; at the size asked for, GitHub would charge ${usd(sv.requested)}. By share: each vCPU sold once, never idle. Effective: the price over the vCPU minutes assigned to jobs. Server administration is not included, and GitHub's included usage is not deducted.${sv.excludedMinutes ? ` ${n0(sv.excludedMinutes)} minutes of jobs that only wait are not charged on GitHub's side.` : ""}${sv.unsampledDays.length ? ` No job detail for ${sv.unsampledDays.map(short).join(", ")}: estimated from the rest of the week.` : ""}</p>`);
    const sold = sv.others.filter((p) => p.usd != null).sort((a, b) => b.usd! - a.usd!), low = sold.at(-1);
    const bars = [{ label: "GitHub", v: sv.sameSize }, ...sold.map((p) => ({ label: p.name, v: p.usd! }))].sort((a, b) => b.v - a.v);
    if (low) page("CI runner prices" + hostBit, `The cheapest other service would have charged ${usd(low.usd!)}, ${x(low.usd!)} our server`, `<p class="lead wide">The same ${n0(sv.jobs)} jobs from ${short(sv.from)} to ${short(new Date(Date.parse(sv.to) - 864e5).toISOString())}, on runners with the same vCPUs at each service's Linux x64 list price.</p>
      ${hbar([...bars.map((b) => ({ ...b, c: INK })), { label: "Our server", v: sv.ownUsd, c: VER }], (v) => (v === sv.ownUsd ? usd(v) : `${usd(v)}, ${x(v)}`), 960)}
      <h2 style="margin-top:5mm">Price per minute</h2><div class="compact">${table(["Service", ...sv.classes.map((c) => `${c.key}, ${c.vcpus} vCPU`), "Billing", "This period", "Per month at this pace"], [
        ["Our server, effective", ...sv.classes.map((c) => usd(c.usdPerMinEffective, 5)), "fixed monthly price", usd(sv.ownUsd), usd(sv.ownUsd * month)],
        ["GitHub", ...sv.classes.map((c) => usd(c.githubUsdPerMin, 3)), BILLING.minute, usd(sv.sameSize), usd(sv.sameSize * month)],
        ...sv.others.map((p) => [p.name, ...p.usdPerMin.map((v) => (v == null ? "–" : usd(v, 3))), BILLING[p.billing], p.usd == null ? "–" : usd(p.usd), p.usd == null ? "–" : usd(p.usd * month)]),
      ], [...sv.classes.map((_, i) => i + 1), sv.classes.length + 2, sv.classes.length + 3])}</div>
      <p style="margin-top:4mm;font-size:8.5pt">Prices read on each provider's page on ${sv.pricesChecked}${sv.pricesStale ? ", <b>more than a quarter ago: review them</b>" : ""}. ${sv.others.filter((p) => p.note).map((p) => `${esc(p.name)}: ${esc(p.note!)}`).join(" ")} Jobs are assumed to take as long everywhere, though processors differ. Plan fees and included usage are left out for every service.</p>`);
  }

  if (runs) {
    const cap = ciCapacity(db, repo, o.from, o.to, { classes: o.classes, hosts: o.hosts, periods: o.fleet });
    const hs = cap.hosts;
    const f1 = (x: number | null) => (x == null ? "–" : x.toFixed(1)), pc = (x: number | null) => (x == null ? "–" : (100 * x).toFixed(0) + "%");
    if (hs.length > 1) page("CI capacity", `${hs.length} self-hosted hosts in this window`, `<p class="lead">Each host is sized on its own runners and assigned vCPUs. Assigned vCPUs are not measured CPU consumption.</p>
      <div class="compact">${table(["Host", "Active", "Runners", "vCPUs", "Busy mean / P95 / peak", "Occupancy", "CPU demand", "Need runners / vCPUs", "Verdict"], hs.map((h) => [h.host, `${short(h.activeFrom)} to ${short(h.activeTo)}`, n0(h.runnersDeclared ?? h.runnersObserved), h.vcpus ?? "?", `${f1(h.busy.mean)} / ${f1(h.busy.p95)} / ${f1(h.busy.peak)}`, pc(h.occupancyP95), pc(h.cpuDemandP95), h.need ? `${h.need.runners} / ${h.need.vcpus}` : "–", h.verdict]), [2, 3])}</div>`);
    for (const m of hs) {
      const hostBit = hs.length > 1 ? ` · ${esc(m.host)}` : "";
      page("CI capacity" + hostBit, `${m.host}: ${f1(m.busy.p95 ?? m.busy.mean)} of ${m.runnersDeclared ?? m.runnersObserved} runners busy ${m.busy.p95 != null ? "at P95" : "on average"}`, `<p class="lead">Self-hosted sizing. A runner process is not a unit of capacity: many runners on one machine can all be free and the CPU still be full. So two ratios: <b>occupancy</b> (busy runners over runners) and <b>CPU demand</b> (busy runners × their class's vCPUs over the host's vCPUs). ${m.source === "snapshots" ? "Busy counts come from runner snapshots, so P95 and peak are exact." : "No runner snapshots yet: only averages are shown (P95 and peak cannot be read from sampled jobs). Run <code>yamazumi watch:runners</code> or keep <code>yamazumi up</code> open for a day."}</p>
        <div class="kpis flat">${kpi("Runners", n0(m.runnersDeclared ?? m.runnersObserved), m.runnersDeclared != null ? "declared" : "seen in the window")}${kpi("Busy, mean / P95 / peak", `${f1(m.busy.mean)} / ${f1(m.busy.p95)} / ${f1(m.busy.peak)}`)}${kpi("vCPU demand " + (m.busy.p95 != null ? "P95" : "mean"), f1(m.cpuDemand.p95 ?? m.cpuDemand.mean), m.vcpus ? `of ${m.vcpus} vCPUs (${pc(m.cpuDemandP95)})` : "host vCPUs not declared")}${kpi("Per busy runner-hour", m.usdPerBusyRunnerHour != null ? usd(m.usdPerBusyRunnerHour, 3) : "–", m.usdPerCpuHour != null ? usd(m.usdPerCpuHour, 3) + " per CPU-hour" : "")}${kpi("Queue wait P50 / P90", `${f1(m.waitP50Min)} / ${f1(m.waitP90Min)} min`)}</div>
        <p style="margin-top:3mm;font-size:9pt">${esc(m.verdict)}</p>
        ${cap.starved.length ? `<p style="margin-top:3mm;font-size:9pt">Queued for a self-hosted label and never picked up by any runner (usually cancelled while waiting): ${cap.starved.slice(0, 4).map((x) => `${esc(x.labels)} ${n0(x.jobs)}`).join(" · ")}.</p>` : ""}
        <p style="margin-top:2mm;font-size:9pt">"Need" keeps P95 at ${(cap.target * 100).toFixed(0)}% load. Declare each host in ci-fleet.json <code>hosts</code> (match, runners, vcpus, usd_month) for CPU demand and cost per busy runner-hour.</p>`);
    }
  }

  const checks = runChecks(db, repo, o.prices);
  page("Checks", "Attribution checks run on this data", `<p class="lead">Invariants must always hold; a failure means the numbers are wrong. Anomalies are patterns that have hidden misattribution before; each lists the changes to inspect.</p>
    ${table(["Result", "Kind", "Check", "Detail"], checks.map((f) => [f.ok ? "ok" : f.kind === "invariant" ? "FAIL" : "review", f.kind, f.check, f.detail + ((f.prs?.length ?? 0) ? " · " + f.prs!.slice(0, 6).map((n) => "#" + n).join(" ") : "")]))}`);

  page("Method and limits", "How these numbers were made", `<div class="row"><div class="col">${table(["Step", "How"], [
      ["Agent calls", "Local agent logs (agentsview or Yamazumi's parsers) and native OpenTelemetry. Each call counted once."],
      ["Attribution", "Branch, orchestrator dispatch, worktree, session, coordination, unattributed. Nothing is dropped; work after a PR closed is not charged to it."],
      ["Cost", "Tokens × published list prices: API-equivalent, not a subscription bill. Reasoning tokens are part of output."],
      ["Outcomes", `GitHub pull requests and merge-queue events as of ${day(lastDay)}. Promotion PRs are not changes.`],
      ["CI", "Every workflow run; jobs from a deterministic sample of runs."],
    ])}</div><div class="col"><h2>Limits</h2><p>${n0(out.unpriced)} calls from models without a published price are excluded from dollar figures, not counted as zero. Session matches are approximate for long sessions that touch several PRs. Open PRs may still merge. Runner minutes are estimates.</p>
    <h2>Reproduce</h2><p>Open source: github.com/Xipher-Labs/yamazumi. This report contains aggregates only; raw logs stay on the machine that produced them.</p></div></div>`);

  const blocks = [0, 1, 0, 0, 0, 2, 2, 0, 2, 2, 2, 0, 2, 2, 2, 2].map((k) => `<i class="${["e", "v", ""][k]}"></i>`).join("");
  const logo = existsSync(ASSETS + "logo-claro.svg") ? readFileSync(ASSETS + "logo-claro.svg", "utf8") : "<b>yamazumi</b>";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(o.title ?? `Agentic delivery report · ${name}`)}</title><style>
@font-face{font-family:Ship;src:${font("ShipporiMincho-Regular.ttf")}}@font-face{font-family:Plus;src:${font("MPLUS1p-Regular.ttf")}}@font-face{font-family:Mid;src:${font("MPLUS1p-Medium.ttf")}}
@page{size:297mm 198mm;margin:0}*{box-sizing:border-box;margin:0;padding:0}body{font-family:Plus,sans-serif;color:${INK};background:${IVORY}}
.page{width:297mm;height:198mm;padding:16mm 20mm 14mm;page-break-after:always;position:relative;background:${IVORY};overflow:hidden}
header{display:flex;justify-content:space-between;font-size:9.5pt;color:${SEC};margin-bottom:9mm}
h1{font-family:Ship,serif;font-weight:400;font-size:30pt;line-height:1.15;margin-bottom:7mm}h2{font-family:Mid;font-weight:400;font-size:11pt;margin:5mm 0 2mm}
p{font-size:10.5pt;line-height:1.6;color:${SEC}}.lead{max-width:160mm;margin-bottom:5mm}
.lbl{font-family:Plus;font-size:12px;fill:${SEC}}.val{font-family:Mid;font-size:12px;fill:${INK}}
.row{display:flex;gap:12mm}.col{flex:1;min-width:0}.col.narrow{flex:.7}
.kpis{display:flex;border-top:1px solid ${LINE};margin-top:7mm;padding-top:5mm}.kpis.flat{border:0;margin:0;padding:0}.kpi{flex:1}
.k,.kpi .k{font-size:9.5pt;color:${SEC}}.kpi .v{font-family:Ship;font-size:21pt;margin-top:1mm}.kpi .n{font-size:8.5pt;color:${SEC};margin-top:1mm}
.big{font-family:Ship;font-size:54pt;line-height:1;margin:3mm 0}
table{border-collapse:collapse;font-size:9.5pt;width:100%}th{font-family:Mid;font-weight:400;text-align:left;color:${SEC};border-bottom:1px solid ${LINE};padding:2mm 2mm 2mm 0}
td{padding:1.6mm 2mm 1.6mm 0;border-bottom:1px solid #ECEBE4;vertical-align:top}table.out td{font-size:9pt}.lead.wide{max-width:none}.dbar{height:1.4mm;background:${INK};margin:1mm 0 0 auto;border-radius:.6mm}.panels{display:grid;grid-template-columns:repeat(3,300px);justify-content:space-between;row-gap:6mm}.panels h2{margin:0}.panels p{font-size:8.5pt;margin-bottom:1mm}.panels .tick{font-size:10px}.months td:first-child{white-space:nowrap}.compact.months td,.compact.months th{padding-top:.6mm;padding-bottom:.6mm}.compact td,.compact th{font-size:8.5pt;padding-top:1mm;padding-bottom:1mm}td.r,th.r{white-space:nowrap}.r{text-align:right}
.find{border-left:3px solid ${VER};padding-left:4mm;margin-bottom:5mm;font-size:10pt;line-height:1.55;color:${SEC}}.find b{font-family:Mid;font-weight:400;display:block;font-size:11pt;margin-bottom:1mm;color:${INK}}
.legend{display:flex;gap:7mm;font-size:9.5pt;color:${SEC};margin:2mm 0 5mm}.legend i{display:inline-block;width:3mm;height:3mm;margin-right:2mm}
.cover h1{font-size:44pt;margin-top:24mm}.logo svg{height:15mm;width:auto}
.blocks{position:absolute;right:22mm;bottom:22mm;display:grid;grid-template-columns:repeat(4,15mm);gap:3mm}.blocks i{display:block;width:15mm;height:15mm;border-radius:1.2mm;background:${INK}}.blocks i.e{background:transparent}.blocks i.v{background:${VER}}
.foot{position:absolute;bottom:9mm;left:20mm;right:20mm;font-size:8pt;color:${SEC};display:flex;justify-content:space-between}
.wf{display:flex;gap:9mm;align-items:center}.wf svg{flex:none}.key div{font-size:10.5pt;color:${SEC};margin:1.6mm 0;white-space:nowrap}.key i{display:inline-block;width:3mm;height:3mm;margin-right:2mm}.key b{font-family:Mid;font-weight:400;color:${INK}}.key span{display:block;font-size:8.5pt;margin-left:5mm}
</style></head><body>
<section class="page cover"><div class="logo">${logo}</div><h1>${esc(o.title ?? "Agentic delivery report")}</h1>
<p style="font-size:13pt">${esc(name)} · ${esc(day(o.from))} – ${esc(day(lastDay))}</p>
<p style="margin-top:6mm;max-width:150mm">Every agent call, pull request, merge-queue entry and CI run in the period, including work that never shipped.</p>
<div class="blocks">${blocks}</div><div class="foot"><span>Yamazumi · github.com/Xipher-Labs/yamazumi</span><span>Generated ${esc(day(new Date().toISOString()))}</span></div></section>
${pages.join("\n")}</body></html>`;
}

const BROWSERS = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];

/** Prints an HTML file to PDF with a locally installed Chromium-based browser. */
export function printPdf(htmlPath: string, pdfPath: string): void {
  const bin = BROWSERS.find((b) => b && existsSync(b));
  if (!bin) throw new Error(`usage: no Chrome, Chromium or Edge found for --pdf (set CHROME_PATH). Open ${htmlPath} in a browser and print it to PDF instead.`);
  const t0 = Date.now();
  try { execFileSync(bin, ["--headless", "--disable-gpu", "--no-pdf-header-footer", `--print-to-pdf=${pdfPath}`, "file://" + htmlPath], { stdio: "ignore" }); }
  catch (e) {
    // Some Chromium builds exit non-zero from their teardown watchdog after writing the PDF.
    if (!(existsSync(pdfPath) && statSync(pdfPath).mtimeMs >= t0 - 1000 && statSync(pdfPath).size > 0)) throw e;
  }
}
