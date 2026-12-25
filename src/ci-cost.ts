// CI cost model: time, runner minutes, CPU minutes and dollars, per job, run, workflow, week,
// runner class and pull request.
//
// Three kinds of runner:
// - github: GitHub-hosted, billed by GitHub per started minute at the class's list price;
// - provider: third-party runners for GitHub Actions (Blacksmith, Depot, Namespace, Ubicloud,
//   WarpBuild, RunsOn, ...), billed by the vendor per minute or per second, usually per vCPU;
// - self-hosted: your own machines, a fixed cost (fleet "periods"). Each day's fleet cost is
//   spread over that day's CPU minutes (runner minutes x class vCPUs). When a period declares
//   the fleet's total vCPUs, CPU minutes are priced at capacity and the rest of the day's cost is
//   reported as idle capacity, which also gives CPU utilization.
// Classes come from config first, then the defaults below (first match on a job label or runner
// name wins). A provider class without a price is reported as unpriced, never as zero.
//
// Jobs are read for a sample of runs; totals are scaled by runs / sampled runs per workflow.
import type { DatabaseSync } from "node:sqlite";

export type RunnerKind = "github" | "provider" | "self-hosted";
export type RunnerClass = {
  match?: string;            // substring of a job label or runner name
  pattern?: string;          // regular expression; a first capture group, if any, is the vCPU count
  kind?: RunnerKind; provider?: string; hosted?: boolean; // hosted: true is the same as kind "github"
  vcpus?: number; usd_per_minute?: number; usd_per_vcpu_minute?: number;
  name?: string;             // how reports call the class (default: its match or pattern)
  mem_gb?: number;           // memory limit, for reference
  billing?: "minute" | "second"; // rounding of each job; GitHub bills started minutes
  note?: string;
};
export type FleetPeriodV = { from: string; to?: string; usd_month: number; vcpus?: number; note?: string };

// Defaults. Third-party list prices were checked on 2026-12-20 from public comparisons and vendor
// pages, and Blacksmith, Depot and Ubicloud again in config/runner-prices.json; they change, so override them in ci-fleet.json "classes" with your contract's prices.
const DEFAULT_CLASSES: RunnerClass[] = [
  { pattern: "^blacksmith-(\\d+)vcpu", kind: "provider", provider: "Blacksmith", usd_per_vcpu_minute: 0.002, billing: "minute" },
  { pattern: "^depot-.*-(\\d+)$", kind: "provider", provider: "Depot", usd_per_vcpu_minute: 0.003, billing: "second" },
  { pattern: "^depot-", kind: "provider", provider: "Depot", vcpus: 2, usd_per_vcpu_minute: 0.003, billing: "second" },
  { pattern: "^namespace-profile-", kind: "provider", provider: "Namespace", usd_per_vcpu_minute: 0.0015, billing: "minute", note: "unit-minute overage price; vCPUs come from your profile" },
  { pattern: "^ubicloud-standard-(\\d+)", kind: "provider", provider: "Ubicloud", usd_per_vcpu_minute: 0.001, billing: "minute", note: "premium runners, the default; 0.000625 if your account uses standard ones" },
  { pattern: "^ubicloud", kind: "provider", provider: "Ubicloud", vcpus: 2, usd_per_vcpu_minute: 0.001, billing: "minute", note: "premium runners, the default; 0.000625 if your account uses standard ones" },
  { pattern: "^warp-.*-(\\d+)x$", kind: "provider", provider: "WarpBuild", usd_per_vcpu_minute: 0.002, billing: "minute" },
  { pattern: "^buildjet-(\\d+)vcpu", kind: "provider", provider: "BuildJet", note: "reported shut down in 2026; no default price" },
  { pattern: "runner=(\\d+)cpu", kind: "provider", provider: "RunsOn", note: "runs in your cloud account; price it from your instance cost" },
  { pattern: "^runs-on=", kind: "provider", provider: "RunsOn", note: "runs in your cloud account; price it from your instance cost" },
  { pattern: "^cirun-", kind: "provider", provider: "Cirun", note: "runs in your cloud account; price it from your instance cost" },
  // GitHub-hosted list prices for private repositories (standard runners).
  { pattern: "^ubuntu-slim", kind: "github", vcpus: 1, usd_per_minute: 0.002 },
  { pattern: "^ubuntu-.*-arm", kind: "github", vcpus: 2, usd_per_minute: 0.005 },
  { pattern: "^ubuntu-", kind: "github", vcpus: 2, usd_per_minute: 0.006 },
  { pattern: "^windows-", kind: "github", vcpus: 2, usd_per_minute: 0.01 },
  { pattern: "^macos-", kind: "github", vcpus: 3, usd_per_minute: 0.062 },
];

export type CiCostRow = {
  key: string; runs: number; wallHours: number; runnerHours: number; cpuHours: number;
  hostedUsd: number; providerUsd: number; selfHostedUsd: number; failedUsd: number; cancelledUsd: number; unpricedHours: number;
};
export type CiCost = {
  byWeek: CiCostRow[]; byClass: CiCostRow[]; byWorkflow: CiCostRow[];
  fleetUsd: number; idleUsd: number | null; cpuUtilization: number | null; sampled: number; runs: number;
  perRunUsd: (workflow: string, day: string) => number; classes: RunnerClass[]; assumed: boolean;
};

export type ResolvedClass = RunnerClass & { kind: RunnerKind; key: string };

/** Class of a job: config classes first, then the defaults; first match on a label or the runner name. */
export function runnerClassifier(cfgClasses: RunnerClass[] = []): (labels: string[], runner: string | null, hosted: number | null) => ResolvedClass {
  const compiled = [...cfgClasses, ...DEFAULT_CLASSES].map((c) => ({ c, re: c.pattern ? new RegExp(c.pattern) : null }));
  return (labels, runner, hosted) => {
    for (const { c, re } of compiled) {
      for (const l of [...labels, runner ?? ""]) {
        const m = re ? re.exec(l) : c.match && l.includes(c.match) ? [l] : null;
        if (!m) continue;
        const kind: RunnerKind = c.kind ?? (c.hosted ? "github" : "self-hosted");
        const vcpus = c.vcpus ?? (m[1] ? Number(m[1]) : undefined);
        const key = kind === "provider" ? `${c.provider ?? "provider"} ${vcpus ? vcpus + " vCPU" : ""}`.trim() : c.name ?? c.match ?? (kind === "github" ? l : c.pattern!);
        return { ...c, kind, vcpus, key };
      }
    }
    return hosted === 1 ? { kind: "github", key: "github-hosted", vcpus: 2, usd_per_minute: 0.006 } : { kind: "self-hosted", key: "self-hosted", vcpus: 1 };
  };
}

export const weekOf = (d: string) => { const t = new Date(d.slice(0, 10) + "T00:00:00Z"); return new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10); };

/** Runs / sampled runs per workflow and week, so periods sampled at different rates (a backfill
 *  at 1 in 50 next to daily collection at 1 in 10) each scale by their own rate. A week with no
 *  sampled run of a workflow falls back to the workflow's rate over the whole window. */
export function sampleScale(db: DatabaseSync, repo: string, from: string, to: string) {
  const byWeek = new Map<string, { n: number; s: number }>(), runCount = new Map<string, { n: number; s: number }>();
  for (const r of db.prepare(`SELECT workflow, substr(created_at, 1, 10) d, count(*) n, sum(jobs_sampled) s FROM ci_runs WHERE repo=? AND created_at >= ? AND created_at < ? AND status='completed' GROUP BY 1, 2`).all(repo, from, to) as any[]) {
    for (const [m, k] of [[byWeek, r.workflow + "|" + weekOf(r.d)], [runCount, r.workflow]] as const) {
      const e = m.get(k) ?? m.set(k, { n: 0, s: 0 }).get(k)!; e.n += r.n; e.s += r.s;
    }
  }
  const scaleOf = (w: string, d: string) => { const c = byWeek.get(w + "|" + weekOf(d)); if (c && c.s) return c.n / c.s; const a = runCount.get(w); return a && a.s ? a.n / a.s : 0; };
  return { runCount, scaleOf };
}

const DAY_MIN = 1440;

export function ciCost(db: DatabaseSync, repo: string, from: string, to: string, cfg: { periods?: FleetPeriodV[]; classes?: RunnerClass[] } = {}): CiCost {
  const classes = [...(cfg.classes ?? []), ...DEFAULT_CLASSES];
  const periods = cfg.periods ?? [];
  const classOf = runnerClassifier(cfg.classes);
  const period = (d: string) => periods.find((p) => d >= p.from && (!p.to || d < p.to));

  const jobs = db.prepare(`SELECT r.run_id, r.workflow, r.conclusion run_conclusion, substr(r.created_at, 1, 10) d, j.labels, j.runner_name, j.hosted,
      max(0, round((julianday(j.completed_at) - julianday(j.started_at)) * 86400) / 60) m
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? AND r.created_at >= ? AND r.created_at < ? AND j.started_at IS NOT NULL
      AND NOT (j.hosted = 0 AND coalesce(j.runner_name, '') = '')`).all(repo, from, to) as any[]; // cancelled while queued: no runner ever took it
  const { runCount, scaleOf } = sampleScale(db, repo, from, to);

  // Self-hosted CPU minutes per day (scaled), to spread each day's fleet cost.
  const dayCpu = new Map<string, number>();
  const enriched = jobs.map((j) => {
    const labels: string[] = JSON.parse(j.labels ?? "[]");
    const c = classOf(labels, j.runner_name, j.hosted);
    const vcpus = c.vcpus ?? 1, scale = scaleOf(j.workflow, j.d);
    const billedMin = c.kind === "github" || c.billing === "minute" ? Math.ceil(j.m) : j.m;
    if (c.kind === "self-hosted") dayCpu.set(j.d, (dayCpu.get(j.d) ?? 0) + j.m * vcpus * scale);
    const usdPerMin = c.usd_per_minute ?? (c.usd_per_vcpu_minute != null ? c.usd_per_vcpu_minute * vcpus : null);
    return { ...j, cls: c.key, kind: c.kind, vcpus, scale, billedMin, usdPerMin };
  });
  const cpuMinuteUsd = (d: string) => {
    const p = period(d);
    if (!p) return null;
    if (p.vcpus) return p.usd_month * 12 / 365 / (p.vcpus * DAY_MIN);           // capacity price
    const used = dayCpu.get(d);
    return used ? (p.usd_month * 12) / 365 / used : null;                          // fully allocated
  };

  const rows = new Map<string, Map<string, CiCostRow>>([["week", new Map()], ["class", new Map()], ["workflow", new Map()]]);
  const row = (dim: string, key: string) => { const m = rows.get(dim)!; return m.get(key) ?? m.set(key, { key, runs: 0, wallHours: 0, runnerHours: 0, cpuHours: 0, hostedUsd: 0, providerUsd: 0, selfHostedUsd: 0, failedUsd: 0, cancelledUsd: 0, unpricedHours: 0 }).get(key)!; };
  const week = (d: string) => { const t = new Date(d + "T00:00:00Z"); return new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10); };
  const runUsd = new Map<string, { usd: number; runs: Set<number> }>(); // workflow|week -> cost of sampled runs
  let allocated = 0;
  for (const j of enriched) {
    const unpriced = j.kind !== "self-hosted" && j.usdPerMin == null;
    const usd = j.kind === "self-hosted" ? (cpuMinuteUsd(j.d) ?? 0) * j.m * j.vcpus : (j.usdPerMin ?? 0) * j.billedMin;
    if (j.kind === "self-hosted") allocated += usd * j.scale;
    for (const [dim, key] of [["week", week(j.d)], ["class", j.cls], ["workflow", j.workflow]] as const) {
      const r = row(dim, key);
      r.runnerHours += (j.m * j.scale) / 60; r.cpuHours += (j.m * j.vcpus * j.scale) / 60;
      if (j.kind === "github") r.hostedUsd += usd * j.scale; else if (j.kind === "provider") r.providerUsd += usd * j.scale; else r.selfHostedUsd += usd * j.scale;
      if (unpriced) r.unpricedHours += (j.m * j.scale) / 60;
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
  const sort = (m: Map<string, CiCostRow>, byKey = false) => [...m.values()].sort((a, b) => (byKey ? a.key.localeCompare(b.key) : b.hostedUsd + b.providerUsd + b.selfHostedUsd - (a.hostedUsd + a.providerUsd + a.selfHostedUsd)));
  const total = [...runCount.values()].reduce((a, c) => ({ n: a.n + c.n, s: a.s + c.s }), { n: 0, s: 0 });
  return {
    byWeek: sort(rows.get("week")!, true), byClass: sort(rows.get("class")!), byWorkflow: sort(rows.get("workflow")!),
    fleetUsd, idleUsd: capacityCpuMin ? Math.max(0, fleetUsd - allocated) : null, cpuUtilization: capacityCpuMin ? usedCpuMin / capacityCpuMin : null,
    sampled: total.s, runs: total.n, classes,
    assumed: !(cfg.classes?.length),
    perRunUsd: (workflow, day) => { const e = runUsd.get(workflow + "|" + week(day)); return e && e.runs.size ? e.usd / e.runs.size : 0; },
  };
}

const cache = new WeakMap<DatabaseSync, Map<string, { at: number; model: CiCost | null }>>();
/** The CI cost model over every collected run, reused for a minute: per-change CI cost (explain,
 *  breakdown, the dashboard) prices each run against the same model instead of rebuilding it. */
export function ciCostAll(db: DatabaseSync, repo: string, cfg: { periods?: FleetPeriodV[]; classes?: RunnerClass[] } = {}): CiCost | null {
  const key = repo + "\t" + JSON.stringify([cfg.periods ?? [], cfg.classes ?? []]);
  const m = cache.get(db) ?? cache.set(db, new Map()).get(db)!;
  const hit = m.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.model;
  const span = db.prepare("SELECT min(substr(created_at, 1, 10)) a, max(substr(created_at, 1, 10)) b FROM ci_runs WHERE repo=? AND status='completed'").get(repo) as any;
  const model = span?.a ? ciCost(db, repo, span.a, new Date(Date.parse(span.b) + 864e5).toISOString().slice(0, 10), cfg) : null;
  m.set(key, { at: Date.now(), model });
  return model;
}

const money = (x: number) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const h = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 0 });

export function ciCostMarkdown(c: CiCost): string {
  const t = (rows: CiCostRow[], name: string) => [`| ${name} | Runs | Wall-clock min | Runner min | CPU min | GitHub-hosted USD | Provider USD | Self-hosted USD | Failed USD | Cancelled USD | Unpriced min |`, "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.key} | ${r.runs ? h(r.runs) : "–"} | ${r.wallHours ? h(r.wallHours * 60) : "–"} | ${h(r.runnerHours * 60)} | ${h(r.cpuHours * 60)} | ${money(r.hostedUsd)} | ${money(r.providerUsd)} | ${money(r.selfHostedUsd)} | ${money(r.failedUsd)} | ${money(r.cancelledUsd)} | ${r.unpricedHours ? h(r.unpricedHours * 60) : "–"} |`)].join("\n");
  return [`${c.runs.toLocaleString("en-US")} runs; jobs read for ${c.sampled.toLocaleString("en-US")} of them and scaled per workflow.`,
    `Self-hosted fleet cost in the period: ${money(c.fleetUsd)}${c.idleUsd != null ? `, of which idle capacity ${money(c.idleUsd)}; CPU utilization ${((c.cpuUtilization ?? 0) * 100).toFixed(1)}%` : " (fully spread over the CPU minutes used; declare the fleet's vCPUs to see idle capacity)"}.`,
    c.assumed ? "Runner classes use defaults (self-hosted = 1 vCPU); declare \"classes\" in ci-fleet.json for real vCPU counts." : "", "",
    "## By week", "", t(c.byWeek, "Week"), "", "## By runner class", "", t(c.byClass, "Class"), "", "## By workflow", "", t(c.byWorkflow.slice(0, 12), "Workflow"), ""].join("\n");
}
