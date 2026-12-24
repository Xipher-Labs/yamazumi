// `yamazumi export:dataroom`: a self-describing, verifiable bundle for an investor data room.
//
//   report.html (+ report.pdf when a Chromium-based browser is available)
//   metrics.json      summary, weekly percentiles, cost by dimension, checks
//   changes.csv       one row per resolved change (the public change contract)
//   checks.json       attribution invariants and anomalies at export time
//   trend.csv         one row per month: cost per merged change P50/P90/P99, overhead, CI USD
//   METHODOLOGY.md    how the numbers are made (attribution, framework, CI)
//   README.md         what the bundle is and how to read it
//   MANIFEST.json     SHA-256 of every file, the ledger fingerprint and the tool version
//
// Aggregates only: no prompts, code, transcripts or session contents leave the ledger.
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { htmlReport, printPdf } from "./report-html.ts";
import { changesCsv } from "./export-changes.ts";
import { changeDetails, dimension, type Teams } from "./breakdown.ts";
import { weeklyPercentiles } from "./explain.ts";
import { runChecks } from "./checks.ts";
import { outcomes, sumOf } from "./outcomes.ts";
import type { FleetPeriod } from "./report.ts";
import { ciCost, type RunnerClass } from "./ci-cost.ts";
import type { HostSpec } from "./ci-capacity.ts";
import type { SavingsConfig } from "./ci-savings.ts";

const DOCS = new URL("../docs/", import.meta.url).pathname;
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");

/** One row per calendar month in the ledger: the numbers a data room tracks over time. */
export function monthlyTrend(db: DatabaseSync, repo: string, prices: string, o: { fleet?: FleetPeriod[]; classes?: RunnerClass[] } = {}): string {
  const span = db.prepare(`SELECT min(substr(coalesce(merged_at, closed_at), 1, 7)) a, max(substr(coalesce(merged_at, closed_at), 1, 7)) b FROM prs WHERE repo=? AND coalesce(merged_at, closed_at) IS NOT NULL`).get(repo) as any;
  const head = "month,merged_changes,agent_usd,cost_per_merged_change_usd,p50_usd,p90_usd,p99_usd,overhead,not_merged_share,ci_usd,queue_entries,queue_yield";
  if (!span?.a) return head + "\n";
  const rows: string[] = [head];
  const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) * p)] : null; };
  const f = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? "" : x.toFixed(d));
  for (let m = span.a; m <= span.b; m = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1)).toISOString().slice(0, 7)) {
    const from = m + "-01", to = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1)).toISOString().slice(0, 10);
    const out = outcomes(db, repo, prices, from, to);
    const direct = sumOf(out, "direct:"), merged = sumOf(out, ":merged");
    const xs = changeDetails(db, repo, prices, { from, to: m + "-31", fleet: o.fleet, classes: o.classes }).filter((c) => c.status !== "discarded").map((c) => c.agent_usd);
    const ci = ciCost(db, repo, from, to, { periods: o.fleet, classes: o.classes }).byWeek.reduce((a, r) => a + r.hostedUsd + r.providerUsd + r.selfHostedUsd, 0);
    const qe = db.prepare(`SELECT sum(kind='AddedToMergeQueueEvent') adds, sum(kind='RemovedFromMergeQueueEvent' AND lower(detail)='merged') merged FROM pr_events WHERE repo=? AND at >= ? AND at < ?`).get(repo, from, to) as any;
    rows.push([m, out.merged, f(out.total), f(out.merged ? out.total / out.merged : null), f(q(xs, 0.5)), f(q(xs, 0.9)), f(q(xs, 0.99)),
      f(direct ? out.total / direct : null, 3), f(out.total ? (out.total - merged) / out.total : null, 4), f(ci), qe.adds ?? 0, f(qe.adds ? qe.merged / qe.adds : null, 3)].join(","));
  }
  return rows.join("\n") + "\n";
}

export function exportDataroom(db: DatabaseSync, repo: string, o: { out: string; from: string; to: string; prices: string; fleet?: FleetPeriod[]; classes?: RunnerClass[]; hosts?: HostSpec[]; savings?: SavingsConfig; teams?: Teams; title?: string; dimensions?: string[]; pdf?: (html: string, pdf: string) => void }) {
  mkdirSync(o.out, { recursive: true });
  const files: Record<string, string> = {};
  const write = (name: string, body: string | Buffer) => { writeFileSync(join(o.out, name), body); files[name] = sha(body); };

  const html = htmlReport(db, repo, { from: o.from, to: o.to, prices: o.prices, fleet: o.fleet, classes: o.classes, hosts: o.hosts, savings: o.savings, teams: o.teams, title: o.title, dimensions: o.dimensions });
  write("report.html", html);
  try {
    (o.pdf ?? printPdf)(join(o.out, "report.html"), join(o.out, "report.pdf"));
    if (existsSync(join(o.out, "report.pdf"))) files["report.pdf"] = sha(readFileSync(join(o.out, "report.pdf")));
  } catch (e) { console.error(`[dataroom] PDF skipped: ${(e as Error).message.replace(/^usage: /, "")}`); }

  const changes = changeDetails(db, repo, o.prices, { from: o.from, to: o.to, fleet: o.fleet, classes: o.classes });
  write("changes.csv", changesCsv(changes.map(({ id, date, repo: r, direct_usd, coordination_usd, tokens, minutes, status }) => ({ id, date, repo: r, direct_usd, coordination_usd, tokens, minutes, status }))));
  write("trend.csv", monthlyTrend(db, repo, o.prices, { fleet: o.fleet, classes: o.classes }));
  const checks = runChecks(db, repo, o.prices);
  write("checks.json", JSON.stringify(checks, null, 2) + "\n");

  const out = outcomes(db, repo, o.prices, o.from, o.to);
  const direct = sumOf(out, "direct:"), merged = sumOf(out, ":merged");
  const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) * p)] : null; };
  const byDim: Record<string, unknown> = {};
  for (const d of o.dimensions ?? ["tier", "area", "executor", "size"]) {
    try {
      const key = dimension(d, o.teams ?? {}), g = new Map<string, number[]>();
      for (const c of changes.filter((c) => c.status !== "discarded")) (g.get(key(c)) ?? g.set(key(c), []).get(key(c))!).push(c.agent_usd);
      byDim[d] = Object.fromEntries([...g].map(([k, xs]) => [k, { changes: xs.length, p50: q(xs, 0.5), p90: q(xs, 0.9), total: xs.reduce((a, x) => a + x, 0) }]));
    } catch { /* dimension not available */ }
  }
  const metrics = {
    repo, period: { from: o.from, to: o.to }, currency: "USD (API-equivalent list prices)",
    summary: { total_usd: out.total, merged_changes: out.merged, cost_per_merged_change_usd: out.merged ? out.total / out.merged : null, overhead: direct ? out.total / direct : null,
      not_merged_share: out.total ? (out.total - merged) / out.total : null, prs_opened: out.opened, unpriced_calls: out.unpriced },
    spend_by_outcome_usd: out.buckets, weekly_cost_percentiles: weeklyPercentiles(changes), cost_by_dimension: byDim,
    ci_cost: (() => { const m = ciCost(db, repo, o.from, o.to, { periods: o.fleet, classes: o.classes }); return { runs: m.runs, fleet_usd: m.fleetUsd, idle_usd: m.idleUsd, cpu_utilization: m.cpuUtilization, by_week: m.byWeek, by_class: m.byClass }; })(),
    checks: { invariants_passed: checks.filter((c) => c.kind === "invariant").every((c) => c.ok), anomalies_to_review: checks.filter((c) => c.kind === "anomaly" && !c.ok).length },
  };
  write("metrics.json", JSON.stringify(metrics, null, 2) + "\n");

  const doc = (f: string) => (existsSync(DOCS + f) ? readFileSync(DOCS + f, "utf8") : "");
  write("METHODOLOGY.md", [`# Methodology\n\nGenerated by Yamazumi for ${repo}, ${o.from} to ${o.to}. The sections below are the project's own documentation at export time.\n`, doc("FRAMEWORK.md"), doc("ATTRIBUTION.md"), doc("CI.md")].join("\n\n---\n\n"));

  write("README.md", `# AI-assisted delivery: ${repo}, ${o.from} to ${o.to}

This folder is generated by Yamazumi (open source: github.com/Xipher-Labs/yamazumi). It
measures what software delivered with coding agents costs, per change that ships and stays.

- **report.pdf / report.html**: the report for people. Start here.
- **metrics.json**: the same figures, machine-readable.
- **trend.csv**: one row per month, to see whether cost per delivered change is falling.
- **changes.csv**: one row per resolved change: direct and coordination cost, tokens,
  minutes to resolve, and status (kept, discarded, pending).
- **checks.json**: attribution invariants and anomalies. Every invariant must pass for the
  figures to hold.
- **METHODOLOGY.md**: how each number is made.
- **MANIFEST.json**: SHA-256 of every file. Any edit after export breaks a hash.

How to read the figures:
- Dollars are API-equivalent: tokens at published list prices, not a subscription bill.
- Cost per change is reported as percentiles (P50, P90, P99), not averages.
- Spend that did not ship (open, closed, reverted, no PR) is reported, never dropped.
- Aggregates only: no prompts, code or transcripts.
`);
  const fp = db.prepare(`SELECT count(*) calls, min(ts) first, max(ts) last, (SELECT count(*) FROM prs WHERE repo=?) prs, (SELECT count(*) FROM ci_runs WHERE repo=?) ci_runs FROM llm_calls`).get(repo, repo) as any;
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const manifest = { tool: `yamazumi ${pkg.version}`, generated_at: new Date().toISOString(), repo, period: { from: o.from, to: o.to },
    ledger: { agent_calls: fp.calls, first_call: fp.first, last_call: fp.last, pull_requests: fp.prs, ci_runs: fp.ci_runs },
    files, verify: "shasum -a 256 <file> must match files[<file>]; re-run `yamazumi export:dataroom` with the same ledger and period to reproduce." };
  writeFileSync(join(o.out, "MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
  return { out: o.out, files: Object.keys(files).concat("MANIFEST.json"), metrics };
}
