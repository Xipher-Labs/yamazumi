// Self-hosted runner sizing: how many runners and vCPUs a host has, how many the jobs actually
// keep busy, and what a busy runner-hour costs.
//
// A runner process is not a unit of capacity on its own: 50 runner processes on one 32-vCPU host
// can be idle at 50 slots and still saturate the CPU. So the report puts two ratios side by side:
// - runner occupancy: busy runners / runners on the host (are there enough slots?);
// - CPU demand: busy runners x their class's vCPUs / the host's vCPUs (is there enough machine?).
// Busy runners come from runner snapshots (`collect:runners`, `watch:runners`) when there are
// enough of them: exact counts. Otherwise they are estimated per hour from the sampled jobs (each
// job weighted by runs / sampled runs of its workflow, capped at the host's runners), so P95 and
// peak are estimates, not counts. Jobs that were
// queued and never picked up by any runner are reported separately: they are the clearest sign
// of a shortage of slots for a label.
import type { DatabaseSync } from "node:sqlite";
import { runnerClassifier, sampleScale, type RunnerClass } from "./ci-cost.ts";

export type HostSpec = { match: string; from?: string; vcpus?: number; runners?: number; usd_month?: number; note?: string };
export type HostCapacity = {
  host: string; pools: string[]; runnersObserved: number; runnersDeclared: number | null; vcpus: number | null;
  activeFrom: string; activeTo: string; days: number; jobs: number; runnerHours: number; cpuHours: number;
  busy: { mean: number; p50: number | null; p95: number | null; peak: number | null }; vcpusPerBusy: number;
  cpuDemand: { mean: number; p95: number | null; peak: number | null };
  occupancyP95: number | null; cpuDemandP95: number | null; // ratios vs runners and vCPUs, at P95 (snapshots) or on average
  waitP50Min: number; waitP90Min: number; source: "snapshots" | "estimate"; snapshots: number;
  usdMonth: number | null; usdPerBusyRunnerHour: number | null; usdPerCpuHour: number | null;
  need: { runners: number; vcpus: number } | null; // to keep P95 at the target load (snapshots only)
  verdict: string;
};
export type Starved = { labels: string; jobs: number };
export type Capacity = { hosts: HostCapacity[]; starved: Starved[]; target: number; from: string; to: string };

const MIN_SNAPSHOTS = 30;
const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] : 0; };

/** Pool = runner name without its trailing index ("ci-host-1-m-07" -> "ci-host-1-m"). */
export const poolOf = (runner: string) => runner.replace(/[-_.]?\d+$/, "");

/** Host of a runner: a declared host whose `match` is in the name, else the pool with a short
 *  trailing pool tag dropped when other pools share that prefix ("ci-host-1-m" -> "ci-host-1"). */
export function declaredHost(runner: string, hosts: HostSpec[]) {
  return hosts.filter(({ match }) => {
    if (!match) return false;
    const at = runner.indexOf(match);
    if (at < 0 || (at && /[a-z0-9]/i.test(runner[at - 1]))) return false;
    const tail = runner.slice(at + match.length);
    return !/^[a-z0-9]/i.test(tail) || (/[a-z]$/i.test(match) && /^\d+$/.test(tail));
  }).sort((a, b) => b.match.length - a.match.length)[0];
}

export function hostResolver(runners: string[], hosts: HostSpec[] = []) {
  const pools = new Set(runners.map(poolOf));
  const stem = (p: string) => p.replace(/-[a-z]{1,3}$/, "");
  const shared = new Map<string, number>();
  for (const p of pools) if (stem(p) !== p) shared.set(stem(p), (shared.get(stem(p)) ?? 0) + 1);
  return (runner: string) => {
    const h = declaredHost(runner, hosts);
    if (h) return h.match;
    const p = poolOf(runner), s = stem(p);
    return s !== p && (shared.get(s) ?? 0) >= 2 ? s : p;
  };
}

export function ciCapacity(db: DatabaseSync, repo: string, from: string, to: string,
  cfg: { classes?: RunnerClass[]; hosts?: HostSpec[]; periods?: { from: string; to?: string; usd_month: number; vcpus?: number }[]; target?: number } = {}): Capacity {
  const target = cfg.target ?? 0.8;
  const classOf = runnerClassifier(cfg.classes);
  const { scaleOf } = sampleScale(db, repo, from, to);
  const jobs = db.prepare(`SELECT r.workflow, r.created_at run_created, j.labels, j.runner_name, j.hosted, j.created_at, j.started_at, j.completed_at
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? AND r.created_at >= ? AND r.created_at < ?`).all(repo, from, to) as any[];

  // Never picked up: queued for a self-hosted label, no runner ever took it.
  const starved = new Map<string, number>();
  for (const j of jobs) {
    if (j.runner_name || j.started_at) continue;
    const labels: string[] = JSON.parse(j.labels ?? "[]");
    if (!labels.includes("self-hosted")) continue;
    const k = labels.filter((l) => l !== "self-hosted").join(", ");
    starved.set(k, (starved.get(k) ?? 0) + scaleOf(j.workflow, j.created_at ?? ""));
  }

  const self = jobs.filter((j) => j.hosted === 0 && j.runner_name && j.started_at && j.completed_at);
  const samples = db.prepare(`SELECT ts, runner, status, busy, labels FROM ci_runner_samples WHERE repo=? AND ts >= ? AND ts < ?`).all(repo, from, to) as any[];
  const hostOf = hostResolver([...self.map((j) => j.runner_name), ...samples.map((x) => x.runner)], cfg.hosts);
  // Per host and snapshot: runners online and busy.
  const sizes = new Map<string, number>();
  for (const j of self) {
    const v = classOf(JSON.parse(j.labels ?? "[]"), j.runner_name, 0).vcpus;
    if (v) sizes.set(j.runner_name, v);
  }
  const snaps = new Map<string, Map<string, { online: number; busy: number; assigned: number; unknown: number }>>();
  for (const x of samples) {
    const h = hostOf(x.runner), m = snaps.get(h) ?? snaps.set(h, new Map()).get(h)!;
    const e = m.get(x.ts) ?? m.set(x.ts, { online: 0, busy: 0, assigned: 0, unknown: 0 }).get(x.ts)!;
    if (x.status === "online") e.online++;
    if (x.busy) {
      e.busy++;
      const matched = classOf(JSON.parse(x.labels ?? "[]"), x.runner, 0);
      const size = matched.key === "self-hosted" ? sizes.get(x.runner) : matched.vcpus;
      if (size) e.assigned += size;
      else e.unknown++;
    }
  }
  const groups = new Map<string, any[]>();
  for (const j of self) { const h = hostOf(j.runner_name); (groups.get(h) ?? groups.set(h, []).get(h)!).push(j); }
  // Snapshot-only hosts still count: unknown sizes must not disappear because no job was sampled.
  for (const host of snaps.keys()) if (!groups.has(host)) groups.set(host, []);

  const hosts: HostCapacity[] = [];
  for (const [host, js] of groups) {
    const spec = cfg.hosts?.find((x) => x.match === host);
    const snapTimes = [...(snaps.get(host)?.keys() ?? [])].map((ts) => Date.parse(ts));
    const jobStarts = js.map((j) => Date.parse(j.started_at)), jobEnds = js.map((j) => Date.parse(j.completed_at));
    const t0 = Math.min(...(jobStarts.length ? jobStarts : snapTimes)), t1 = Math.max(...(jobEnds.length ? jobEnds : snapTimes));
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) continue;
    let runnerMin = 0, cpuTotal = 0;
    const waits: number[] = [];
    for (const j of js) {
      const w = scaleOf(j.workflow, j.run_created);
      const vcpus = classOf(JSON.parse(j.labels ?? "[]"), j.runner_name, 0).vcpus ?? 1;
      const a = Date.parse(j.started_at), b = Math.max(a, Date.parse(j.completed_at));
      runnerMin += ((b - a) / 60e3) * w; cpuTotal += ((b - a) / 60e3) * w * vcpus;
      if (j.created_at) waits.push(Math.max(0, (a - Date.parse(j.created_at)) / 60e3));
    }
    const days = Math.max(1 / 24, (t1 - t0) / 864e5);
    const hostSnaps = [...(snaps.get(host)?.values() ?? [])];
    const runnersObserved = hostSnaps.length ? Math.max(...hostSnaps.map((x) => x.online)) : new Set(js.map((j) => j.runner_name)).size;
    const runnersDeclared = spec?.runners ?? null;
    const runners = runnersDeclared ?? runnersObserved;
    const vcpusPerBusy = runnerMin ? cpuTotal / runnerMin : 1; // average class vCPUs of the work this host ran
    const source = hostSnaps.length >= MIN_SNAPSHOTS ? "snapshots" as const : "estimate" as const;
    // Mean busy runners is unbiased from sampled jobs; percentiles are not (one sampled run of 15
    // parallel jobs counts as 150), so P95 and peak come only from snapshots.
    const busySnaps = hostSnaps.map((x) => x.busy);
    const meanBusy = source === "snapshots" ? busySnaps.reduce((x, y) => x + y, 0) / busySnaps.length : runnerMin / (days * 1440);
    const p95 = source === "snapshots" ? q(busySnaps, 0.95) : null, peak = source === "snapshots" ? Math.max(...busySnaps) : null;
    // A host's own vCPUs and price; with a single self-hosted host the fleet period is that host.
    const lastDay = new Date(t1).toISOString().slice(0, 10);
    const period = cfg.periods?.find((p) => lastDay >= p.from && (!p.to || lastDay < p.to));
    const single = groups.size === 1;
    const vcpus = spec?.vcpus ?? (single ? period?.vcpus ?? null : null);
    const usdMonth = spec?.usd_month ?? (single ? period?.usd_month ?? null : null);
    const usd = usdMonth != null ? (usdMonth * 12 / 365) * days : null;
    const assigned = hostSnaps.map(x => x.assigned + x.unknown * vcpusPerBusy);
    const assignedP95 = p95 == null ? null : q(assigned, 0.95);
    const demand = assignedP95 ?? meanBusy * vcpusPerBusy;
    const level = p95 ?? meanBusy, label = p95 != null ? "P95" : "on average";
    const occ = runners ? level / runners : null, dem = vcpus ? demand / vcpus : null;
    const need = p95 != null ? { runners: Math.ceil(p95 / target), vcpus: Math.ceil(demand / target) } : null;
    const verdict = (p95 != null && hostSnaps.some(x=>x.unknown) ? "Estimated missing sizes. " : "") + (dem != null && dem > 1 ? `CPU oversubscribed ${label} (${demand.toFixed(0)} vCPUs wanted of ${vcpus})`
      : occ != null && occ > target ? `runner slots tight ${label} (${level.toFixed(1)} busy of ${runners})`
      : p95 != null && occ != null && occ < 0.3 && (dem == null || dem < 0.3) ? `oversized: P95 uses ${(100 * Math.max(dem ?? 0, occ)).toFixed(0)}% of the host`
      : source === "estimate" ? `${meanBusy.toFixed(1)} of ${runners} runners busy on average; take runner snapshots for P95 and peak`
      : vcpus == null ? `declare the host's vCPUs to check CPU headroom`
      : "headroom at P95");
    hosts.push({
      host, pools: [...new Set(js.map((j) => poolOf(j.runner_name)))].sort(), runnersObserved, runnersDeclared, vcpus,
      activeFrom: new Date(t0).toISOString().slice(0, 10), activeTo: new Date(t1).toISOString().slice(0, 10), days, jobs: js.length,
      runnerHours: runnerMin / 60, cpuHours: cpuTotal / 60,
      busy: { mean: meanBusy, p50: source === "snapshots" ? q(busySnaps, 0.5) : null, p95, peak }, vcpusPerBusy,
      cpuDemand: { mean: p95 == null ? demand : assigned.reduce((a,b)=>a+b,0)/assigned.length, p95: assignedP95, peak: peak == null ? null : assigned.reduce((a,b)=>Math.max(a,b),0) },
      occupancyP95: occ, cpuDemandP95: dem, waitP50Min: q(waits, 0.5), waitP90Min: q(waits, 0.9), source, snapshots: hostSnaps.length,
      usdMonth, usdPerBusyRunnerHour: usd != null && runnerMin ? usd / (runnerMin / 60) : null, usdPerCpuHour: usd != null && cpuTotal ? usd / (cpuTotal / 60) : null,
      need, verdict,
    });
  }
  hosts.sort((a, b) => b.runnerHours - a.runnerHours);
  return { hosts, starved: [...starved].map(([labels, jobs]) => ({ labels, jobs })).filter((s) => s.jobs >= 1).sort((a, b) => b.jobs - a.jobs), target, from, to };
}

const f1 = (x: number | null) => (x == null ? "–" : x.toFixed(1));
const pct = (x: number | null) => (x == null ? "–" : `${(100 * x).toFixed(0)}%`);
const usd = (x: number | null) => (x == null ? "–" : "USD " + x.toFixed(x < 1 ? 3 : 2));

export function ciCapacityMarkdown(c: Capacity): string {
  const out = [`Self-hosted capacity, ${c.from} to ${c.to}. Busy runners from runner snapshots where there are at least ${MIN_SNAPSHOTS}, else only the mean (from sampled jobs); occupancy and CPU demand are at P95 with snapshots, else on average; "need" keeps P95 at ${(c.target * 100).toFixed(0)}% load.`, "",
    "| Host | Active | Source | Runners | vCPUs | Busy runners mean / P95 / peak | Occupancy | vCPU demand mean / P95 / peak | CPU demand | Wait P50 / P90 | USD per busy runner-h | USD per CPU-h | Need runners / vCPUs | Verdict |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...c.hosts.map((h) => `| ${h.host} | ${h.activeFrom} to ${h.activeTo} | ${h.source === "snapshots" ? `${h.snapshots} snapshots` : "estimate"} | ${h.runnersDeclared ?? h.runnersObserved}${h.runnersDeclared == null ? " seen" : ""} | ${h.vcpus ?? "?"} | ${f1(h.busy.mean)} / ${f1(h.busy.p95)} / ${f1(h.busy.peak)} | ${pct(h.occupancyP95)} | ${f1(h.cpuDemand.mean)} / ${f1(h.cpuDemand.p95)} / ${f1(h.cpuDemand.peak)} | ${pct(h.cpuDemandP95)} | ${f1(h.waitP50Min)} / ${f1(h.waitP90Min)} min | ${usd(h.usdPerBusyRunnerHour)} | ${usd(h.usdPerCpuHour)} | ${h.need ? `${h.need.runners} / ${h.need.vcpus}` : "–"} | ${h.verdict} |`), ""];
  if (c.starved.length) out.push("Jobs queued for a self-hosted label that no runner ever picked up (scaled; usually cancelled while waiting):", "", "| Labels | Jobs |", "|---|---|", ...c.starved.slice(0, 8).map((s) => `| ${s.labels} | ${Math.round(s.jobs).toLocaleString("en-US")} |`), "");
  out.push("Runner counts are the distinct runner names seen in the window unless declared in ci-fleet.json \"hosts\" (match, runners, vcpus, usd_month). Without a host's vCPUs only slot occupancy can be judged; a runner process is not a CPU.");
  return out.join("\n");
}
