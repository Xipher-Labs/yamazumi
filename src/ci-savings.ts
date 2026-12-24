// What a self-hosted CI server costs per minute of each runner, and what GitHub would have charged
// for the same jobs.
//
// Our side. Each runner gets the share of the server its vCPU limit represents, and that share of
// the monthly price. Two prices follow: by share (each vCPU sold once, no idle time) and effective
// (the whole price over the vCPU minutes assigned to jobs). Effective is the lower one when the
// runners' limits add up to more than the server has and the server is busy.
//
// GitHub's side. Each job is rounded up to a whole minute, as GitHub bills it, at the list price of
// a size. Which size is a judgement, so there are three:
// - floor: every job on the standard 2-core runner, even those that had 4 or 8 vCPUs here;
// - requested: the size the job's own label asks for (`requests` in ci-fleet.json);
// - same size: the vCPUs of the runner that took it, which can be larger than the job asked for.
// Durations are the ones measured here. Jobs in `exclude_jobs` are left out of GitHub's side only.
//
// Jobs are read for a sample of runs and scaled per workflow and week; `margin` is the 95% sampling
// error of the requested-size total. Jobs cancelled before a runner took them never ran.
import type { DatabaseSync } from "node:sqlite";
import { runnerClassifier, sampleScale, weekOf, type RunnerClass } from "./ci-cost.ts";
import type { HostSpec } from "./ci-capacity.ts";

/** GitHub list prices, Linux x64, private repositories, USD per minute. Checked 2026-12-24:
 *  https://docs.github.com/en/billing/reference/actions-runner-pricing */
export const GITHUB_LINUX: { vcpus: number; usd: number; name: string }[] = [
  { vcpus: 1, usd: 0.002, name: "1-core (slim)" }, { vcpus: 2, usd: 0.006, name: "2-core" }, { vcpus: 4, usd: 0.012, name: "4-core" },
  { vcpus: 8, usd: 0.022, name: "8-core" }, { vcpus: 16, usd: 0.042, name: "16-core" }, { vcpus: 32, usd: 0.082, name: "32-core" }, { vcpus: 64, usd: 0.162, name: "64-core" },
];
export const githubSize = (vcpus: number) => GITHUB_LINUX.find((s) => s.vcpus >= vcpus) ?? GITHUB_LINUX.at(-1)!;

export type SavingsConfig = { classes?: RunnerClass[]; hosts?: HostSpec[]; requests?: { match: string; vcpus: number }[]; exclude_jobs?: string[] };
export type SavingsClass = {
  key: string; runners: number; vcpus: number; memGb: number | null; share: number; jobs: number; minutes: number; billedMinutes: number; avgJobMin: number; p50JobMin: number; // jobs that only wait are left out of both
   usdPerMinFull: number; usdPerMinEffective: number; ownUsd: number; github: string; githubUsdPerMin: number; githubUsd: number;
};
export type Savings = {
  host: string; from: string; to: string; days: number; vcpus: number; usdMonth: number; ownUsd: number; minutes: number; jobs: number; sampledRuns: number;
  used: number; classes: SavingsClass[]; floor: number; requested: number; sameSize: number; margin: number; excludedMinutes: number; unsampledDays: string[];
  byDay: { d: string; own: number; floor: number; requested: number; sameSize: number }[]; // jobs by the day their run started
};

/** Average and median of [value, weight] pairs. */
function typical(xs: [number, number][]) {
  const total = xs.reduce((a, [, w]) => a + w, 0); let seen = 0;
  if (!total) return { avgJobMin: 0, p50JobMin: 0 };
  return { avgJobMin: xs.reduce((a, [v, w]) => a + v * w, 0) / total, p50JobMin: xs.sort((a, b) => a[0] - b[0]).find(([, w]) => (seen += w) >= total / 2)![0] };
}

export function ciSavings(db: DatabaseSync, repo: string, from: string, to: string, cfg: SavingsConfig): Savings | null {
  const h = cfg.hosts?.find((x) => x.vcpus && x.usd_month);
  if (!h) return null;
  if (h.from && h.from > from) from = h.from; // the price only holds since the server exists
  if (from >= to) return null;
  const classOf = runnerClassifier(cfg.classes), { scaleOf } = sampleScale(db, repo, from, to);
  const jobs = db.prepare(`SELECT r.run_id, r.workflow, substr(r.created_at, 1, 10) d, j.name, j.labels, j.runner_name,
      max(0, round((julianday(j.completed_at) - julianday(j.started_at)) * 86400) / 60) m
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? AND r.created_at >= ? AND r.created_at < ? AND j.runner_name LIKE ? AND j.started_at IS NOT NULL AND j.completed_at IS NOT NULL`)
    .all(repo, from, to, `%${h.match}%`) as any[];
  if (!jobs.length) return null;
  const days = (Date.parse(to) - Date.parse(from)) / 864e5, perDay = (h.usd_month! * 12) / 365, ownUsd = perDay * days;
  const fullVcpuMin = perDay / (h.vcpus! * 1440);
  const m = new Map<string, SavingsClass & { names: Set<string>; cpu: number; mins: [number, number][] }>();
  const perRun = new Map<string, Map<number, number>>(); // workflow|week -> run -> requested-size dollars
  const daily = new Map(Array.from({ length: days }, (_, i) => { const d = new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10); return [d, { d, own: perDay, floor: 0, requested: 0, sameSize: 0 }]; }));
  let cpu = 0, floor = 0, requested = 0, sameSize = 0, excludedMinutes = 0;
  for (const j of jobs) {
    const labels: string[] = JSON.parse(j.labels ?? "[]"), c = classOf(labels, j.runner_name, 0), v = c.vcpus ?? 1, w = scaleOf(j.workflow, j.d), billed = Math.ceil(j.m), gh = githubSize(v);
    const e = m.get(c.key) ?? m.set(c.key, { key: c.key, runners: 0, vcpus: v, memGb: c.mem_gb ?? null, share: v / h.vcpus!, jobs: 0, minutes: 0, billedMinutes: 0, avgJobMin: 0, p50JobMin: 0, usdPerMinFull: fullVcpuMin * v, usdPerMinEffective: 0, ownUsd: 0, github: gh.name, githubUsdPerMin: gh.usd, githubUsd: 0, names: new Set(), cpu: 0, mins: [] }).get(c.key)!;
    e.names.add(j.runner_name); e.jobs += w; e.minutes += j.m * w; e.billedMinutes += billed * w; e.cpu += j.m * v * w; cpu += j.m * v * w;
    if (cfg.exclude_jobs?.includes(j.name)) { excludedMinutes += j.m * w; continue; }
    e.mins.push([j.m, w]);
    const ask = cfg.requests?.find((r) => labels.some((l) => l.includes(r.match)))?.vcpus ?? v, usd = billed * githubSize(Math.min(ask, v)).usd;
    e.githubUsd += billed * gh.usd * w; sameSize += billed * gh.usd * w; requested += usd * w; floor += billed * GITHUB_LINUX[1].usd * w;
    const t = daily.get(j.d)!; t.sameSize += billed * gh.usd * w; t.requested += usd * w; t.floor += billed * GITHUB_LINUX[1].usd * w;
    const k = j.workflow + "|" + weekOf(j.d), g = perRun.get(k) ?? perRun.set(k, new Map()).get(k)!;
    g.set(j.run_id, (g.get(j.run_id) ?? 0) + usd * w);
  }
  // Sampling error: runs are the sampled unit; runs without jobs on this server count as zero.
  const sampled = db.prepare(`SELECT workflow, substr(created_at, 1, 10) d, count(*) N, sum(jobs_sampled) n FROM ci_runs WHERE repo=? AND created_at >= ? AND created_at < ? AND status='completed' GROUP BY 1, 2`).all(repo, from, to) as any[];
  const strata = new Map<string, { N: number; n: number }>();
  for (const r of sampled) { const k = r.workflow + "|" + weekOf(r.d), s = strata.get(k) ?? strata.set(k, { N: 0, n: 0 }).get(k)!; s.N += r.N; s.n += r.n; }
  let variance = 0;
  for (const [k, g] of perRun) {
    const { N, n } = strata.get(k)!, xs = [...g.values()], mean = xs.reduce((a, x) => a + x, 0) / n;
    if (n > 1) variance += n * (1 - n / N) * ((xs.reduce((a, x) => a + (x - mean) ** 2, 0) + (n - xs.length) * mean ** 2) / (n - 1));
  }
  const effective = cpu ? ownUsd / cpu : 0;
  const classes = [...m.values()].map(({ names, cpu: used, mins, ...e }) => ({ ...e, runners: names.size, ...typical(mins), usdPerMinEffective: effective * e.vcpus, ownUsd: effective * used })).sort((a, b) => b.vcpus - a.vcpus || b.minutes - a.minutes);
  const byDay = new Map<string, number>();
  for (const r of sampled) byDay.set(r.d, (byDay.get(r.d) ?? 0) + r.n);
  return {
    host: h.match, from, to, days, vcpus: h.vcpus!, usdMonth: h.usd_month!, ownUsd, minutes: classes.reduce((a, c) => a + c.minutes, 0), jobs: classes.reduce((a, c) => a + c.jobs, 0),
    sampledRuns: sampled.reduce((a, r) => a + r.n, 0), used: cpu / (h.vcpus! * 1440 * days), classes, floor, requested, sameSize, margin: 1.96 * Math.sqrt(variance), excludedMinutes, unsampledDays: [...byDay].filter(([, n]) => !n).map(([d]) => d).sort(), byDay: [...daily.values()],
  };
}

const usd = (x: number, dp = 0) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const n0 = (x: number) => Math.round(x).toLocaleString("en-US");
const pct = (x: number) => (100 * x).toFixed(1) + "%";

export function ciSavingsMarkdown(s: Savings | null): string {
  if (!s) return `No server to compare. Declare it in ci-fleet.json: "hosts": [{ "match": "ci-host-1", "from": "2026-01-01", "vcpus": 60, "usd_month": 250 }], and give each runner class its vCPUs under "classes".`;
  const month = 365 / 12 / s.days, row = (label: string, x: number) => `| ${label} | ${usd(x)} | ${usd(x * month)} | ${usd((x - s.ownUsd) * month)} | ${(x / s.ownUsd).toFixed(1)}x |`;
  return [`${s.host}, ${s.from} to ${new Date(Date.parse(s.to) - 864e5).toISOString().slice(0, 10)}: ${n0(s.minutes)} runner minutes in ${n0(s.jobs)} jobs, for ${usd(s.ownUsd, 2)} (${usd(s.usdMonth)} a month). Assigned vCPU time was ${pct(s.used)} of the server's ${s.vcpus} vCPUs.`, "",
    "| Runner | Count | vCPU / RAM | Share of server | Minutes | Job, median / average | Our price per minute, by share | Our price per minute, effective | GitHub size | GitHub price per minute | Our cost | GitHub cost |", "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...s.classes.map((c) => `| ${c.key} | ${c.runners} | ${c.vcpus} / ${c.memGb ?? "?"} GB | ${pct(c.share)} | ${n0(c.minutes)} | ${c.p50JobMin.toFixed(1)} / ${c.avgJobMin.toFixed(1)} min | ${usd(c.usdPerMinFull, 5)} | ${usd(c.usdPerMinEffective, 5)} | ${c.github} | ${usd(c.githubUsdPerMin, 3)} | ${usd(c.ownUsd, 2)} | ${usd(c.githubUsd)} |`), "",
    "| GitHub-hosted, list price | This period | Per month at this pace | Saved per month | Against our cost |", "|---|---|---|---|---|",
    row("Floor: every job on 2 cores", s.floor), row("Size each job asks for", s.requested), row("Same size as the runner used", s.sameSize), "",
    `Sampling error of the middle row: ±${usd(s.margin)} for the period (95%). ${n0(s.excludedMinutes)} minutes of excluded jobs are left out of GitHub's side.`,
    s.unsampledDays.length ? `No job detail for ${s.unsampledDays.join(", ")}: estimated from the rest of the week.` : "",
    "Assumes the same jobs would run for the same time on GitHub. Server administration is not included. GitHub plans include some usage each month, not deducted here."].filter((x, i, a) => x || a[i - 1]).join("\n");
}
