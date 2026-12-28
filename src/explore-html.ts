// The interactive report: one self-contained HTML file (no network, no build step for the reader).
// Months with their weeks, a comparison of any two periods, editable rules and every change behind
// the numbers. The local server serves the same page at /explore and redraws it when data arrives.
import { blocksSvg, calendarSvg, flowSvg, gapSvg, pathSvg, rangeSvg, shiftSvg, type Flow } from "./charts.ts";
import { outcomes } from "./outcomes.ts";
import { FLOW_COLORS, spendFlows } from "./report-html.ts";
import { fleetSavings, type Savings, type SavingsConfig } from "./ci-savings.ts";
import { ciCapacity, type HostCapacity, type HostSpec } from "./ci-capacity.ts";
import type { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { changeDetails } from "./breakdown.ts";
import { explainChange } from "./explain.ts";
import { DEFAULT_RULES, type Rule } from "./alerts.ts";
import { DEMO_REPO } from "./demo.ts";
import { panelSvg, timeline, TIMELINE_METRICS, type TimelineMetric, type TimelineMonth } from "./timeline.ts";
import type { FleetPeriod } from "./report.ts";
import type { RunnerClass } from "./ci-cost.ts";

const WEB = new URL("../web/", import.meta.url).pathname;

export type ExploreChange = { n?: number; title?: string; why?: string; date: string; status: "merged" | "closed"; usd: number; direct: number; hours: number; lines: number; ci: number; tier?: string; area?: string; executor?: string };
export type ExploreData = { repo: string; title: string; generated: string; live: boolean; demo: boolean; anonymous: boolean; metrics: TimelineMetric[]; months: TimelineMonth[]; rules: Record<string, number>; changes: ExploreChange[]; savings: Savings | null; savingsHosts: Savings[]; missingSavingsHosts: string[]; capacityHosts: HostCapacity[]; flows: { from: string; flows: Flow[] }[]; colors: Record<string, string> };

/** `anonymous` leaves out the repository, PR numbers, titles, areas, executors and reasons. */
export function exploreData(db: DatabaseSync, repo: string, prices: string, o: { months?: number; until?: string; fleet?: FleetPeriod[]; classes?: RunnerClass[]; hosts?: HostSpec[]; savings?: SavingsConfig; rules?: Rule[]; title?: string; anonymous?: boolean; live?: boolean; explainTop?: number } = {}): ExploreData {
  const all = changeDetails(db, repo, prices, { fleet: o.fleet, classes: o.classes });
  const months = timeline(db, repo, prices, { ...o, changes: all });
  const from = months[0]?.from ?? "9999", to = months.at(-1)?.to ?? "0000";
  const inside = all.filter((c) => c.date >= from && c.date < to);
  const titles = new Map((db.prepare("SELECT number, title FROM prs WHERE repo=?").all(repo) as any[]).map((p) => [p.number, String(p.title ?? "")]));
  const top = new Set([...inside].sort((a, b) => b.agent_usd - a.agent_usd).slice(0, o.anonymous ? 0 : o.explainTop ?? 25).map((c) => c.number));
  const changes = inside.map((c): ExploreChange => {
    const row: ExploreChange = { date: c.date, status: c.status === "discarded" ? "closed" : "merged", usd: +c.agent_usd.toFixed(4), direct: +c.direct_usd.toFixed(4), hours: +(c.minutes / 60).toFixed(1), lines: c.lines, ci: c.ci_runs };
    if (c.tier) row.tier = c.tier;
    if (o.anonymous) return row;
    row.n = c.number; row.title = titles.get(c.number);
    const area = c.labels.find((l) => l.startsWith("area:"));
    if (area) row.area = area.slice(5);
    if (c.executor) row.executor = c.executor;
    if (top.has(c.number)) { try { row.why = explainChange(db, repo, c.number, prices).drivers.map((d) => d.replace(/:.*$/, "").replace(/\.$/, "")).join("; "); } catch { /* no detail */ } }
    return row;
  });
  const rules: Record<string, number> = {};
  for (const r of o.rules ?? DEFAULT_RULES) {
    const m = TIMELINE_METRICS.find((x) => x.alert === r.metric), v = m && (m.better === "up" ? r.below : r.above);
    if (m && v != null) rules[m.key] = v;
  }
  const flows = months.map((m) => ({ from: m.from, flows: spendFlows(outcomes(db, repo, prices, m.from, m.to)).filter((f) => f.v > 0) })).filter((f) => f.flows.length);
  const savingsReports = o.savings ? fleetSavings(db, repo, from, to, o.savings) : [];
  const savingsHosts = savingsReports.map((r) => r.result).filter((s): s is Savings => !!s);
  const missingSavingsHosts = savingsReports.filter((r) => !r.result).map((r) => r.host);
  if (o.anonymous) {
    savingsHosts.forEach((s, i) => { s.host = i ? `server-${i + 1}` : "server"; });
    missingSavingsHosts.forEach((_, i) => { missingSavingsHosts[i] = `server-missing-${i + 1}`; });
  }
  const savings = savingsHosts[0] ?? null;
  const capacityHosts = ciCapacity(db, repo, from, to, { classes: o.classes, hosts: o.hosts ?? o.savings?.hosts, periods: o.fleet }).hosts;
  if (o.anonymous) capacityHosts.forEach((h, i) => { h.host = `server-${i + 1}`; });
  return { repo: o.anonymous ? "anonymous" : repo, title: o.title ?? (o.anonymous ? "Delivery, month by month" : `${repo.split("/")[1]}, month by month`), generated: new Date().toISOString(), live: !!o.live, demo: repo === DEMO_REPO, anonymous: !!o.anonymous, metrics: TIMELINE_METRICS, months, rules, changes, savings, savingsHosts, missingSavingsHosts, capacityHosts, flows, colors: FLOW_COLORS };
}

const read = (f: string) => readFileSync(WEB + f, "utf8");
const font = (f: string) => (existsSync(WEB + "assets/" + f) ? `url(data:font/ttf;base64,${readFileSync(WEB + "assets/" + f).toString("base64")})` : "local(serif)");

export function exploreHtml(d: ExploreData): string {
  const logo = existsSync(WEB + "assets/logo-claro.svg") ? read("assets/logo-claro.svg") : "Yamazumi";
  const pick = (k: string, t: string) => `<label>${t} <select id="f-${k}"></select></label>`;
  if (!d.months.length) return `<!doctype html><title>Yamazumi</title><p>No delivery data for these months yet. Run yamazumi collect first.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Yamazumi · Delivery explorer</title><style>
@font-face{font-family:Ship;src:${font("ShipporiMincho-Regular.ttf")}}@font-face{font-family:Plus;src:${font("MPLUS1p-Regular.ttf")}}@font-face{font-family:Mid;src:${font("MPLUS1p-Medium.ttf")}}
${read("explore.css")}</style></head><body><div class="wrap">
<header>${logo}<span class="sp"></span><span id="status" role="status"></span></header>
<main><h1 id="title"></h1><p id="range"></p>
<div class="legend"><span><i style="background:#E4E3DA;border-top:2px solid #8A8FB0"></i>The month</span><span><i style="background:#151B46"></i>Each week in it</span><span><i style="background:#151B46;opacity:.62"></i>Week not finished</span><span><i style="background:#ED4824"></i>Breaks a rule</span></div>
<div class="grid" id="grid"></div>
<section id="detail"><h2>One metric, closer</h2><div class="controls"><label>Metric <select id="metric"></select></label></div><p id="about"></p><div id="big" style="margin-top:18px"></div><p style="font-size:14px;margin-top:10px">Select a week to see its changes below.</p><details style="margin-top:14px"><summary>Show as a table</summary><div class="scroll" id="bigtable"></div></details></section>
<section><h2>What changed between two periods</h2><div class="controls"><label>From <select id="a"></select></label><label>To <select id="b"></select></label></div><p>Bar length is how many times each measure moved; to the right is better. It shows what happened, not why.</p><div id="shift" class="chart"></div><details style="margin-top:14px"><summary>Show as a table</summary><div class="scroll" id="cmp"></div></details></section>
<section><h2>Output and cost, week by week</h2><p>Each point is a week, joined in order. Right is more merged pull requests per day; down is less agent spend per merged change. The red point is the latest; hollow points are weeks not finished or cut by the month.</p><div id="path" class="chart"></div></section>
<section><h2>Every day</h2><p id="callead"></p><div id="cal" class="chart scroll"></div></section>
<section id="flow"><h2>Where the agent spend went</h2><div class="controls"><label>Month <select id="flowm"></select></label></div><div id="flowsvg" class="chart"></div></section>
<section id="savings"><h2>What CI would have cost on GitHub</h2><div class="scroll"><table id="svhosts"></table></div><p id="svmissing" hidden></p><div class="controls" id="svhostwrap" hidden><label>Host <select id="svhost"></select></label></div><p id="svlead"></p><p id="svsum" role="status"></p><div id="svblocks" class="chart"></div><h3>Prices at other services</h3><div class="scroll"><table id="svprov"></table></div><p id="svprovnote" style="font-size:14px;margin-top:12px"></p><h3>Added up day by day</h3><div id="svgap" class="chart"></div><h3>What a thousand minutes cost on each runner</h3><div class="legend"><span><i style="background:#ED4824;border-radius:50%"></i>Our server</span><span><i style="background:#151B46;border-radius:50%"></i>GitHub, same size</span><span>Logarithmic scale</span></div><div id="svrange" class="chart"></div><details style="margin-top:14px"><summary>Show as a table</summary><div class="scroll"><table><thead><tr><th>Runner</th><th class="r">Count</th><th class="r">vCPU / RAM</th><th class="r">Share of server</th><th class="r">Minutes</th><th class="r">Job, median / average</th><th class="r">Ours per minute, by share</th><th class="r">Ours per minute, effective</th><th class="r">GitHub per minute, same size</th></tr></thead><tbody id="svrows"></tbody></table></div></details><p id="svnote" style="font-size:14px;margin-top:12px"></p></section>
<section id="capacity"><h2>Self-hosted capacity by host</h2><p>Assigned vCPUs from runner snapshots or sampled jobs. These figures are not measured CPU consumption.</p><div class="scroll"><table id="caphosts"></table></div></section>
<section id="rules"><h2>Rules</h2><p>Set the limit you accept for each metric. Weeks that break it turn red in every chart. Rules stay in this browser; download them as alerts.json to get the same checks from <code>yamazumi alerts</code>.</p><div class="scroll"><table class="rules"><thead><tr><th>Metric</th><th>Limit per week</th><th>Result</th></tr></thead><tbody id="rulebody"></tbody></table></div><div class="controls"><button id="save">Download alerts.json</button><button id="reset">Restore defaults</button></div></section>
<section id="changes"><h2>The changes behind the numbers</h2><div class="controls"><input type="search" id="q" placeholder="Number or title" aria-label="Search changes">${pick("area", "Area")}${pick("tier", "Review tier")}${pick("executor", "Executor")}${pick("status", "Result")}<button id="clear">Clear filters</button></div><p id="count" role="status"></p>
<div class="legend"><span><i style="background:#151B46;border-radius:50%"></i>Merged</span><span><i style="background:#ED4824;border-radius:50%"></i>Closed or reverted</span><span>Cost on a logarithmic scale</span></div><div id="scatter" style="margin-top:12px"></div>
<div class="scroll"><table><thead><tr><th>Change</th><th class="hide">Area</th><th class="r hide"><button data-sort="date">Date</button></th><th class="r hide"><button data-sort="lines">Lines</button></th><th class="r hide"><button data-sort="ci">CI runs</button></th><th class="r"><button data-sort="usd">Agent cost</button></th></tr></thead><tbody id="rows"></tbody></table></div><p id="more" style="font-size:14px;margin-top:12px"></p></section>
</main></div><div id="tip" role="tooltip" hidden></div>
<script>window.yzExplore=${JSON.stringify(d).replace(/</g, "\\u003c")};const panelSvg=${panelSvg.toString()};${[blocksSvg, calendarSvg, flowSvg, gapSvg, pathSvg, rangeSvg, shiftSvg].map((f) => `const ${f.name}=${f.toString()};`).join("")}</script><script>${read("explore.js")}</script></body></html>`;
}
