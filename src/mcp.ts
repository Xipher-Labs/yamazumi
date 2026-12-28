// `yamazumi mcp`: a Model Context Protocol server over stdio (newline-delimited JSON-RPC), so
// Claude Code, Codex, Cursor or any MCP client can ask Yamazumi about delivery cost directly.
// No SDK and no dependencies. Read-mostly: every tool queries the local ledger; none writes to
// GitHub or to agent configuration. Tool errors are returned in the result with isError, as the
// protocol asks, so the model can see and correct them.
import type { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { changeDetails, breakdownTable, topChanges, type Teams } from "./breakdown.ts";
import { explainChange, explainMarkdown, weeklyPercentiles } from "./explain.ts";
import { runChecks, checksMarkdown } from "./checks.ts";
import { compare, cutAfterPrs } from "./compare.ts";
import { outcomes, sumOf } from "./outcomes.ts";
import type { FleetPeriod } from "./report.ts";
import { ciCost, ciCostMarkdown, type RunnerClass } from "./ci-cost.ts";
import { fleetSavings, ciSavingsMarkdown, type SavingsConfig } from "./ci-savings.ts";
import { ciCapacity, ciCapacityMarkdown, type HostSpec } from "./ci-capacity.ts";
import { monthRows, monthsBack, monthsMarkdown } from "./months.ts";
import { monthlyTrend } from "./dataroom.ts";
import { queueHealth, queueMarkdown } from "./queue.ts";
import { alertText, DEFAULT_RULES, evaluate, metricsFor } from "./alerts.ts";

const VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
type Ctx = { db: DatabaseSync; repo?: string; prices: string; fleet: FleetPeriod[]; classes: RunnerClass[]; hosts?: HostSpec[]; savings?: SavingsConfig; teams: Teams; version: string };
type Tool = { name: string; title: string; description: string; inputSchema: object; run: (a: any, c: Ctx) => { text: string; data?: unknown } };

const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const window = { from: { type: "string", description: "Start date YYYY-MM-DD (default: 30 days ago)" }, to: { type: "string", description: "End date YYYY-MM-DD, exclusive (default: tomorrow)" } };
const repoProp = { repo: { type: "string", description: "owner/name; defaults to the server's --repo" } };
const repoOf = (a: any, c: Ctx) => { const r = a.repo ?? c.repo; if (!r) throw new Error("No repository: pass repo as owner/name or start the server with --repo."); return r as string; };
const span = (a: any) => ({ from: a.from ?? daysAgo(30), to: a.to ?? daysAgo(-1) });
const money = (x: number) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const TOOLS: Tool[] = [
  {
    name: "delivery_summary", title: "Delivery summary",
    description: "Agent spend for a period split by what happened to the work (merged, open, closed, reverted, after-close, no PR), cost per merged change, and overhead. Start here.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window } },
    run: (a, c) => {
      const repo = repoOf(a, c), { from, to } = span(a), o = outcomes(c.db, repo, c.prices, from, to);
      const merged = sumOf(o, ":merged"), direct = sumOf(o, "direct:");
      const data = { repo, from, to, total_usd: o.total, merged_prs: o.merged, cost_per_merged_change_usd: o.merged ? o.total / o.merged : null,
        overhead: direct ? o.total / direct : null, not_merged_share: o.total ? (o.total - merged) / o.total : null, buckets_usd: o.buckets, prs_opened: o.opened, unpriced_calls: o.unpriced };
      return { data, text: [`${repo}, ${from} to ${to}`, `Agent spend ${money(o.total)} (API-equivalent) for ${o.merged} merged PRs: ${data.cost_per_merged_change_usd == null ? "–" : money(data.cost_per_merged_change_usd)} per merged change, overhead ${data.overhead?.toFixed(2) ?? "–"}x.`,
        `${((data.not_merged_share ?? 0) * 100).toFixed(1)}% of spend did not go into a merged change.`, "Buckets (USD): " + Object.entries(o.buckets).map(([k, v]) => `${k} ${v!.toFixed(0)}`).join(", ")].join("\n") };
    },
  },
  {
    name: "cost_by_dimension", title: "Cost per change by dimension",
    description: "Cost per change grouped by a dimension: area, label:<prefix>, priority, tier, executor, author, size, status, week or team. Shows median and P90 per change, confident-attribution share and CI cost.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window, by: { type: "string", description: "Dimension, e.g. tier, area, executor, size, team" } }, required: ["by"] },
    run: (a, c) => {
      const repo = repoOf(a, c), changes = changeDetails(c.db, repo, c.prices, { ...span(a), fleet: c.fleet, classes: c.classes });
      return { text: breakdownTable(changes, a.by, c.teams) };
    },
  },
  {
    name: "cost_percentiles_by_week", title: "Weekly cost percentiles",
    description: "P50, P90, P99 and max of agent cost per merged change, by the week it merged. Use instead of averages to see the typical change and the expensive tail over time.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window } },
    run: (a, c) => {
      const rows = weeklyPercentiles(changeDetails(c.db, repoOf(a, c), c.prices, { ...span(a), fleet: c.fleet, classes: c.classes }));
      return { data: rows, text: ["| Week | Merged | P50 | P90 | P99 | Max |", "|---|---|---|---|---|---|", ...rows.map((w) => `| ${w.week} | ${w.n} | ${money(w.p50)} | ${money(w.p90)} | ${money(w.p99)} | ${money(w.max)} |`)].join("\n") };
    },
  },
  {
    name: "most_expensive_changes", title: "Most expensive changes",
    description: "The most expensive changes in a period with coordination share, size, time open, CI runs and tier. Follow up with explain_change.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window, limit: { type: "number", description: "How many (default 10)" } } },
    run: (a, c) => ({ text: topChanges(changeDetails(c.db, repoOf(a, c), c.prices, { ...span(a), fleet: c.fleet, classes: c.classes }), Math.min(Number(a.limit ?? 10), 50)) }),
  },
  {
    name: "ci_cost", title: "CI time and cost",
    description: "CI time and money for a period: runs, wall-clock hours, runner hours, CPU hours (runner minutes x class vCPUs), GitHub-hosted dollars (per-minute list price, rounded up per job), third-party provider dollars (Blacksmith, Depot, Namespace, Ubicloud, WarpBuild, RunsOn; per vCPU-minute), self-hosted dollars (fixed fleet cost spread over CPU minutes), failed and cancelled cost, idle capacity — by week, runner class and workflow.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window } },
    run: (a, c) => { const { from, to } = span(a); const m = ciCost(c.db, repoOf(a, c), from, to, { periods: c.fleet, classes: c.classes });
      return { text: ciCostMarkdown(m), data: { runs: m.runs, fleetUsd: m.fleetUsd, idleUsd: m.idleUsd, cpuUtilization: m.cpuUtilization, byWeek: m.byWeek, byClass: m.byClass, byWorkflow: m.byWorkflow.slice(0, 20) } }; },
  },
  {
    name: "ci_savings", title: "Self-hosted CI against GitHub-hosted",
    description: "What a self-hosted CI server costs per minute of each runner class (its share of the server's vCPUs and price), and what GitHub-hosted runners would have charged for the same jobs at the Linux x64 list price of a runner with the same vCPUs, plus the same jobs at Depot, Blacksmith and Ubicloud list prices. An estimate, not a bill.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window } },
    run: (a, c) => { const { from, to } = span(a); const reports = fleetSavings(c.db, repoOf(a, c), from, to, c.savings ?? {});
      return { text: reports.map(x => x.result ? ciSavingsMarkdown(x.result) : x.host + ": insufficient data").join("\n\n") || ciSavingsMarkdown(null), data: reports.length > 1 ? { hosts: reports } : reports[0]?.result ?? {} }; },
  },
  {
    name: "ci_capacity", title: "Self-hosted runner sizing",
    description: "Self-hosted sizing per host: runners, busy runners (mean, and P95/peak from runner snapshots), runner occupancy, vCPU demand against the host's vCPUs, queue wait, cost per busy runner-hour and per CPU-hour, the runners and vCPUs needed to keep P95 at 80%, and jobs no runner ever picked up. A runner process is not a CPU: read occupancy and CPU demand together.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window } },
    run: (a, c) => { const { from, to } = span(a); const m = ciCapacity(c.db, repoOf(a, c), from, to, { classes: c.classes, hosts: c.hosts, periods: c.fleet }); return { text: ciCapacityMarkdown(m), data: m }; },
  },
  {
    name: "month_by_month", title: "Month by month",
    description: "The last N calendar months side by side (the current one to date): PRs opened, merged, closed without merging, lead time P50/P90, merge-queue yield, agent spend, cost per merged change and its P50/P90/P99, spend that did not merge, CI runs, runner hours, failure share and CI cost — with agent-data coverage per month, so months whose session logs are gone are read for delivery and CI only.",
    inputSchema: { type: "object", properties: { ...repoProp, months: { type: "number", description: "How many months (default 3, max 12)" } } },
    run: (a, c) => { const rows = monthRows(c.db, repoOf(a, c), c.prices, monthsBack(Math.min(12, Math.max(2, Number(a.months ?? 3)))), { fleet: c.fleet, classes: c.classes }); return { text: monthsMarkdown(rows), data: rows }; },
  },
  {
    name: "merge_queue_health", title: "Merge-queue health",
    description: "Merge groups built per merge, merges per hour, share of groups cancelled or failed, green-group duration P50/P90, slowest workflows and jobs in merge_group, and queue removals by reason. Use it to see whether throughput is limited by restarts or by job speed.",
    inputSchema: { type: "object", properties: { ...repoProp, ...window } },
    run: (a, c) => { const { from, to } = span(a); const h = queueHealth(c.db, repoOf(a, c), from, to); return { text: queueMarkdown(h), data: h }; },
  },
  {
    name: "monthly_trend", title: "Monthly trend",
    description: "One row per month: merged changes, agent spend, cost per merged change and its P50/P90/P99, overhead, share that did not merge, CI dollars, merge-queue entries and yield. CSV.",
    inputSchema: { type: "object", properties: { ...repoProp } },
    run: (a, c) => ({ text: monthlyTrend(c.db, repoOf(a, c), c.prices, { fleet: c.fleet, classes: c.classes }) }),
  },
  {
    name: "delivery_alerts", title: "Delivery alerts",
    description: "Evaluates alert rules over the last N days (default 7): attribution invariants failing, share of spend that did not merge above 30%, CI failure share above 20%, merge-queue yield below 0.6, unless custom rules are given.",
    inputSchema: { type: "object", properties: { ...repoProp, days: { type: "number" }, rules: { type: "array", items: { type: "object" } } } },
    run: (a, c) => { const repo = repoOf(a, c), days = Number(a.days ?? 7), to = daysAgo(-1), from = daysAgo(days);
      const found = evaluate(metricsFor(c.db, repo, c.prices, from, to, { fleet: c.fleet, classes: c.classes }), a.rules ?? DEFAULT_RULES);
      return { text: alertText(repo, from, to, found), data: found }; },
  },
  {
    name: "explain_change", title: "Explain a change's cost",
    description: "Why one pull request cost what it cost: direct vs coordination, the sessions that paid for it, token mix (cache reads/writes, output) and drivers such as long contexts, review rounds, queue re-entries, size or time open.",
    inputSchema: { type: "object", properties: { ...repoProp, pr: { type: "number", description: "Pull request number" } }, required: ["pr"] },
    run: (a, c) => { const e = explainChange(c.db, repoOf(a, c), Number(a.pr), c.prices, { periods: c.fleet, classes: c.classes }); return { data: e, text: explainMarkdown(e) }; },
  },
  {
    name: "attribution_checks", title: "Attribution checks",
    description: "Runs Yamazumi's attribution invariants and anomaly detectors. Any failed invariant means the numbers are wrong; anomalies list PRs to inspect.",
    inputSchema: { type: "object", properties: { ...repoProp } },
    run: (a, c) => { const f = runChecks(c.db, repoOf(a, c), c.prices); return { data: f, text: checksMarkdown(f) }; },
  },
  {
    name: "compare_before_after", title: "Before / after a change",
    description: "Compares same-length windows around a cut (a CI fix or a queue policy landing): merge-group minutes, PRs per hour, queue yield, manual removals, runner wait and runner hours per merged PR. Give a cut time or a list of PRs whose last merge is the cut.",
    inputSchema: { type: "object", properties: { ...repoProp, cut: { type: "string", description: "ISO time of the change" }, cut_after_prs: { type: "array", items: { type: "number" } }, span_hours: { type: "number", description: "Window per side (default 24)" }, base: { type: "string", description: "Merge target branch (default: the most common pull-request base)" } } },
    run: (a, c) => {
      const repo = repoOf(a, c), cut = a.cut ?? (a.cut_after_prs?.length ? cutAfterPrs(c.db, repo, a.cut_after_prs) : undefined);
      if (!cut) throw new Error("Pass cut (ISO time) or cut_after_prs.");
      return { text: compare(c.db, repo, cut, Number(a.span_hours ?? 24), a.base) };
    },
  },
];

export function serveMcp(ctx: Omit<Ctx, "version">) {
  const c: Ctx = { ...ctx, version: VERSIONS[2] };
  const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let m: any;
    try { m = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: "Parse error" } }); }
    const reply = (result: object) => m.id !== undefined && send({ id: m.id, result });
    const fail = (code: number, message: string) => m.id !== undefined && send({ id: m.id, error: { code, message } });
    const requested = m.params?._meta?.["io.modelcontextprotocol/protocolVersion"] ?? m.params?.protocolVersion;
    if (requested && VERSIONS.includes(requested)) c.version = requested;
    switch (m.method) {
      case "initialize":
        return reply({ protocolVersion: c.version, capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "yamazumi", title: "Yamazumi", version: "0.3.0" },
          instructions: "Yamazumi measures agentic software delivery: what each change cost in agent tokens, where spend went (merged, open, closed, no PR), why expensive changes cost more, CI and merge-queue waste. Call delivery_summary first, then cost_by_dimension, most_expensive_changes and explain_change. Dollars are API-equivalent list prices, not a subscription bill." });
      case "ping": return reply({});
      case "tools/list":
        return reply({ resultType: "complete", tools: TOOLS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })) });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === m.params?.name);
        if (!tool) return fail(-32602, `Unknown tool: ${m.params?.name}`);
        try {
          const { text, data } = tool.run(m.params?.arguments ?? {}, c);
          return reply({ resultType: "complete", content: [{ type: "text", text }], ...(data !== undefined ? { structuredContent: { result: data } } : {}), isError: false });
        } catch (e) {
          return reply({ resultType: "complete", content: [{ type: "text", text: (e as Error).message.replace(/^usage: /, "") }], isError: true });
        }
      }
      default:
        if (m.id === undefined) return; // notifications (initialized, cancelled, ...)
        return fail(-32601, `Method not found: ${m.method}`);
    }
  });
}
