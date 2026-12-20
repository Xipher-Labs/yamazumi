// CI cost model: time, runner minutes, CPU minutes and dollars, per job, run, workflow, week,
// runner class and pull request.
//
// Runner classes (config "classes", first match on a job label or runner name wins) give vCPUs
// and, for GitHub-hosted runners, a per-minute list price. GitHub bills each hosted job rounded
// up to the next whole minute; the model does the same.
//
// Self-hosted runners are a fixed cost (fleet "periods"). Each day's fleet cost is spread over
// that day's CPU minutes (runner minutes x class vCPUs). When a period declares the fleet's
// total vCPUs, CPU minutes are priced at capacity (cost / (vCPUs x minutes)) and the rest of
// the day's cost is reported as idle capacity, which also gives CPU utilization.
//
// Jobs are read for a sample of runs; totals are scaled by runs / sampled runs per workflow.
import type { DatabaseSync } from "node:sqlite";

export type RunnerClass = { match: string; vcpus?: number; usd_per_minute?: number; hosted?: boolean; note?: string };
export type FleetPeriodV = { from: string; to?: string; usd_month: number; vcpus?: number; note?: string };

const DEFAULT_CLASSES: RunnerClass[] = [
  // GitHub-hosted list prices for private repositories; override in ci-fleet.json "classes".
  { match: "ubuntu-slim", vcpus: 1, usd_per_minute: 0.002, hosted: true },
  { match: "ubuntu-24.04-arm", vcpus: 2, usd_per_minute: 0.005, hosted: true },
  { match: "ubuntu", vcpus: 2, usd_per_minute: 0.006, hosted: true },
  { match: "windows", vcpus: 2, usd_per_minute: 0.01, hosted: true },
  { match: "macos", vcpus: 3, usd_per_minute: 0.062, hosted: true },
];

export type CiCostRow = {
  key: string; runs: number; wallHours: number; runnerHours: number; cpuHours: number;
  hostedUsd: number; selfHostedUsd: number; failedUsd: number; cancelledUsd: number;
};
export type CiCost = {
  byWeek: CiCostRow[]; byClass: CiCostRow[]; byWorkflow: CiCostRow[];
  fleetUsd: number; idleUsd: number | null; cpuUtilization: number | null; sampled: number; runs: number;
  perRunUsd: (workflow: string, day: string) => number; classes: RunnerClass[]; assumed: boolean;
};

const DAY_MIN = 1440;

export function ciCost(db: DatabaseSync, repo: string, from: string, to: string, cfg: { periods?: FleetPeriodV[]; classes?: RunnerClass[] } = {}): CiCost {
  const classes = [...(cfg.classes ?? []), ...DEFAULT_CLASSES];
  const periods = cfg.periods ?? [];
  const classOf = (labels: string[], runner: string | null, hosted: number | null): RunnerClass => {
    for (const c of classes) if (labels.some((l) => l.includes(c.match)) || (runner ?? "").includes(c.match)) return c;
    return { match: hosted === 1 ? "github-hosted" : "self-hosted", vcpus: hosted === 1 ? 2 : 1, usd_per_minute: hosted === 1 ? 0.006 : undefined, hosted: hosted === 1 };
  };
  const period = (d: string) => periods.find((p) => d >= p.from && (!p.to || d < p.to));

  const jobs = db.prepare(`SELECT r.run_id, r.workflow, r.conclusion run_conclusion, substr(r.created_at, 1, 10) d, j.labels, j.runner_name, j.hosted,
      max(0, (julianday(j.completed_at) - julianday(j.started_at)) * 1440) m
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? AND r.created_at >= ? AND r.created_at < ? AND j.started_at IS NOT NULL`).all(repo, from, to) as any[];
  const runCount = new Map((db.prepare(`SELECT workflow, count(*) n, sum(jobs_sampled) s FROM ci_runs WHERE repo=? AND created_at >= ? AND created_at < ? AND status='completed' GROUP BY 1`).all(repo, from, to) as any[]).map((r) => [r.workflow, { n: r.n, s: r.s }]));
  const scaleOf = (w: string) => { const c = runCount.get(w); return c && c.s ? c.n / c.s : 0; };

  // Self-hosted CPU minutes per day (scaled), to spread each day's fleet cost.
  const dayCpu = new Map<string, number>();
  const enriched = jobs.map((j) => {
    const labels: string[] = JSON.parse(j.labels ?? "[]");
    const c = classOf(labels, j.runner_name, j.hosted);
    const hosted = c.hosted ?? j.hosted === 1;
    const vcpus = c.vcpus ?? 1, scale = scaleOf(j.workflow);
    const billedMin = hosted ? Math.ceil(j.m) : j.m;
    if (!hosted) dayCpu.set(j.d, (dayCpu.get(j.d) ?? 0) + j.m * vcpus * scale);
    return { ...j, cls: c.match, hosted, vcpus, scale, billedMin, usdPerMin: c.usd_per_minute ?? 0 };
  });
  const cpuMinuteUsd = (d: string) => {
    const p = period(d);
    if (!p) return null;
    if (p.vcpus) return p.usd_month * 12 / 365 / (p.vcpus * DAY_MIN);           // capacity price
    const used = dayCpu.get(d);
    return used ? (p.usd_month * 12) / 365 / used : null;                          // fully allocated
  };

  const rows = new Map<string, Map<string, CiCostRow>>([["week", new Map()], ["class", new Map()], ["workflow", new Map()]]);
  const row = (dim: string, key: string) => { const m = rows.get(dim)!; return m.get(key) ?? m.set(key, { key, runs: 0, wallHours: 0, runnerHours: 0, cpuHours: 0, hostedUsd: 0, selfHostedUsd: 0, failedUsd: 0, cancelledUsd: 0 }).get(key)!; };
  const week = (d: string) => { const t = new Date(d + "T00:00:00Z"); return new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10); };
  const runUsd = new Map<string, { usd: number; runs: Set<number> }>(); // workflow|week -> cost of sampled runs
  let allocated = 0;
  for (const j of enriched) {
    const usd = j.hosted ? j.billedMin * j.usdPerMin : (cpuMinuteUsd(j.d) ?? 0) * j.m * j.vcpus;
    if (!j.hosted) allocated += usd * j.scale;
    for (const [dim, key] of [["week", week(j.d)], ["class", j.cls], ["workflow", j.workflow]] as const) {
      const r = row(dim, key);
      r.runnerHours += (j.m * j.scale) / 60; r.cpuHours += (j.m * j.vcpus * j.scale) / 60;
      if (j.hosted) r.hostedUsd += usd * j.scale; else r.selfHostedUsd += usd * j.scale;
      if (j.run_conclusion === "failure") r.failedUsd += usd * j.scale;
      if (j.run_conclusion === "cancelled") r.cancelledUsd += usd * j.scale;
    }
    const k = j.workflow + "|" + week(j.d);
    const e = runUsd.get(k) ?? runUsd.set(k, { usd: 0, runs: new Set() }).get(k)!;
    e.usd += usd; e.runs.add(j.run_id);
  }
  // Run counts and wall-clock time come from every run, not only sampled ones.
  for (const r of db.prepare(`SELECT workflow, substr(created_at, 1, 10) d, count(*) n, sum(max(0, (julianday(updated_at) - julianday(coalesce(started_at, created_at))) * 24)) h
      FROM ci_runs WHERE repo=? AND created_at >= ? AND created_at < ? AND status='completed' GROUP BY 1, 2`).all(repo, from, to) as any[]) {
    for (const [dim, key] of [["week", week(r.d)], ["workflow", r.workflow]] as const) { const x = row(dim, key); x.runs += r.n; x.wallHours += r.h; }
  }

  // Fixed fleet cost over the period, idle capacity and CPU utilization.
  let fleetUsd = 0, capacityCpuMin = 0, usedCpuMin = 0;
  for (let t = Date.parse(from); t < Date.parse(to); t += 864e5) {
    const d = new Date(t).toISOString().slice(0, 10), p = period(d);
    if (!p) continue;
    fleetUsd += (p.usd_month * 12) / 365;
    if (p.vcpus) { capacityCpuMin += p.vcpus * DAY_MIN; usedCpuMin += dayCpu.get(d) ?? 0; }
  }
  const sort = (m: Map<string, CiCostRow>, byKey = false) => [...m.values()].sort((a, b) => (byKey ? a.key.localeCompare(b.key) : b.hostedUsd + b.selfHostedUsd - (a.hostedUsd + a.selfHostedUsd)));
  const total = [...runCount.values()].reduce((a, c) => ({ n: a.n + c.n, s: a.s + c.s }), { n: 0, s: 0 });
  return {
    byWeek: sort(rows.get("week")!, true), byClass: sort(rows.get("class")!), byWorkflow: sort(rows.get("workflow")!),
    fleetUsd, idleUsd: capacityCpuMin ? Math.max(0, fleetUsd - allocated) : null, cpuUtilization: capacityCpuMin ? usedCpuMin / capacityCpuMin : null,
    sampled: total.s, runs: total.n, classes,
    assumed: !(cfg.classes?.length),
    perRunUsd: (workflow, day) => { const e = runUsd.get(workflow + "|" + week(day)); return e && e.runs.size ? e.usd / e.runs.size : 0; },
  };
}

const money = (x: number) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const h = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 0 });

export function ciCostMarkdown(c: CiCost): string {
  const t = (rows: CiCostRow[], name: string) => [`| ${name} | Runs | Wall-clock h | Runner h | CPU h | GitHub-hosted USD | Self-hosted USD | Failed USD | Cancelled USD |`, "|---|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.key} | ${r.runs ? h(r.runs) : "–"} | ${r.wallHours ? h(r.wallHours) : "–"} | ${h(r.runnerHours)} | ${h(r.cpuHours)} | ${money(r.hostedUsd)} | ${money(r.selfHostedUsd)} | ${money(r.failedUsd)} | ${money(r.cancelledUsd)} |`)].join("\n");
  return [`${c.runs.toLocaleString("en-US")} runs; jobs read for ${c.sampled.toLocaleString("en-US")} of them and scaled per workflow.`,
    `Self-hosted fleet cost in the period: ${money(c.fleetUsd)}${c.idleUsd != null ? `, of which idle capacity ${money(c.idleUsd)}; CPU utilization ${((c.cpuUtilization ?? 0) * 100).toFixed(1)}%` : " (fully spread over the CPU minutes used; declare the fleet's vCPUs to see idle capacity)"}.`,
    c.assumed ? "Runner classes use defaults (self-hosted = 1 vCPU); declare \"classes\" in ci-fleet.json for real vCPU counts." : "", "",
    "## By week", "", t(c.byWeek, "Week"), "", "## By runner class", "", t(c.byClass, "Class"), "", "## By workflow", "", t(c.byWorkflow.slice(0, 12), "Workflow"), ""].join("\n");
}
