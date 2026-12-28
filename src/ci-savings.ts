// What a self-hosted CI server costs per minute of each runner, and what GitHub would have charged
// for the same jobs.
//
// Our side. Each runner gets the share of the server its vCPU limit represents, and that share of
// the monthly price. Two prices follow: by share (each vCPU sold once, no idle time) and effective
// (the whole price over the vCPU minutes assigned to jobs). Effective is the lower one when the
// runners' limits add up to more than the server has and the server is busy.
//
// GitHub's side. Each job is rounded up to a whole minute, as GitHub bills it, at the Linux x64 list
// price of a runner with the same vCPUs as the one that took it: 8-core for 8, 4-core for 4.
// A free large runner can take a job that asked for less, so `requested` prices the size the job's
// own label asks for (`requests` in ci-fleet.json). It is a check on the result, not the result.
// Durations are the ones measured here. Jobs in `exclude_jobs` are left out of GitHub's side only.
//
// Other hosted services price the same jobs the same way, each with its own sizes and rounding
// (config/runner-prices.json).
//
// Jobs are read for a sample of runs and scaled per workflow and week; `margin` is the 95% sampling
// error of the same-size total. Jobs cancelled before a runner took them never ran.
import type { DatabaseSync } from "node:sqlite";
import { runnerClassifier, sampleScale, weekOf, type RunnerClass } from "./ci-cost.ts";
import { declaredHost, type HostSpec } from "./ci-capacity.ts";
import { GITHUB, OTHERS, PRICES_CHECKED, PRICES_MAX_AGE_DAYS, pricesStale, sizeFor } from "./runner-prices.ts";

export const GITHUB_LINUX = GITHUB.sizes.map((s) => ({ ...s, name: `${s.vcpus}-core${s.vcpus === 1 ? " (slim)" : ""}` }));
export const githubSize = (vcpus: number) => GITHUB_LINUX.find((s) => s.vcpus >= vcpus) ?? GITHUB_LINUX.at(-1)!;

export type SavingsConfig = { classes?: RunnerClass[]; hosts?: HostSpec[]; requests?: { match: string; vcpus: number }[]; exclude_jobs?: string[] };
export type SavingsClass = {
  key: string; runners: number; vcpus: number; memGb: number | null; share: number; jobs: number; minutes: number; billedMinutes: number; avgJobMin: number; p50JobMin: number; // jobs that only wait are left out of both
   usdPerMinFull: number; usdPerMinEffective: number; ownUsd: number; github: string; githubUsdPerMin: number; githubUsd: number;
};
/** Another hosted service: its price for each runner class, and for the same jobs. Null when it sells no runner that large. */
export type SavingsProvider = { name: string; billing: "minute" | "second"; source: string; note: string | null; usdPerMin: (number | null)[]; usd: number | null }; // usdPerMin: one per class, in the order of `classes`
export type Savings = {
  host: string; from: string; to: string; days: number; vcpus: number; usdMonth: number; ownUsd: number; minutes: number; jobs: number; sampledRuns: number;
  used: number; classes: SavingsClass[]; sameSize: number; requested: number; margin: number | null; coverage: { stratum: string; runs: number; sampled: number }[]; excludedMinutes: number; unsampledDays: string[];
  byDay: { d: string; own: number; sameSize: number }[]; // jobs by the day their run started
  others: SavingsProvider[]; pricesChecked: string; pricesStale: boolean;
};

/** Average and median of [value, weight] pairs. */
function typical(xs: [number, number][]) {
  const total = xs.reduce((a, [, w]) => a + w, 0); let seen = 0;
  if (!total) return { avgJobMin: 0, p50JobMin: 0 };
  return { avgJobMin: xs.reduce((a, [v, w]) => a + v * w, 0) / total, p50JobMin: xs.sort((a, b) => a[0] - b[0]).find(([, w]) => (seen += w) >= total / 2)![0] };
}

export function fleetSavings(db: DatabaseSync, repo: string, from: string, to: string, cfg: SavingsConfig) {
  const names = new Set<string>();
  return (cfg.hosts ?? []).map(host => {
    if (!host.match || names.has(host.match)) throw new Error("Host names must be unique and non-empty");
    names.add(host.match);
    return { host: host.match, result: host.vcpus && host.usd_month ? ciSavings(db, repo, from, to, cfg, host) : null };
  });
}

export function ciSavings(db: DatabaseSync, repo: string, from: string, to: string, cfg: SavingsConfig, selected?: HostSpec): Savings | null {
  const h = selected ?? cfg.hosts?.find((x) => x.vcpus && x.usd_month);
  if (!h) return null;
  if (h.from && h.from > from) from = h.from; // the price only holds since the server exists
  if (from >= to) return null;
  const classOf = runnerClassifier(cfg.classes), { scaleOf } = sampleScale(db, repo, from, to);
  const jobs = db.prepare(`SELECT r.run_id, r.workflow, substr(r.created_at, 1, 10) d, j.name, j.labels, j.runner_name,
      max(0, round((julianday(j.completed_at) - julianday(j.started_at)) * 86400) / 60) m
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? AND r.created_at >= ? AND r.created_at < ? AND r.status='completed' AND r.jobs_sampled=1 AND j.hosted=0 AND instr(j.runner_name, ?) > 0 AND j.started_at IS NOT NULL AND j.completed_at IS NOT NULL`)
    .all(repo, from, to, h.match).filter(j => declaredHost(String(j.runner_name),cfg.hosts ?? [])?.match === h.match) as any[];
  if (!jobs.length) return null;
  const days = (Date.parse(to) - Date.parse(from)) / 864e5, perDay = (h.usd_month! * 12) / 365, ownUsd = perDay * days;
  const fullVcpuMin = perDay / (h.vcpus! * 1440);
  const m = new Map<string, SavingsClass & { names: Set<string>; cpu: number; mins: [number, number][] }>();
  const perRun = new Map<string, Map<number, number>>(); // workflow|week -> run -> same-size dollars
  const daily = new Map(Array.from({ length: days }, (_, i) => { const d = new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10); return [d, { d, own: perDay, sameSize: 0 }]; }));
  const spent = new Map<string, { minute: number; second: number }>(); // class -> minutes to pay, by rounding rule
  let cpu = 0, requested = 0, sameSize = 0, excludedMinutes = 0;
  for (const j of jobs) {
    const labels: string[] = JSON.parse(j.labels ?? "[]"), c = classOf(labels, j.runner_name, 0), v = c.vcpus ?? 1, w = scaleOf(j.workflow, j.d), billed = Math.ceil(j.m), gh = githubSize(v);
    const e = m.get(c.key) ?? m.set(c.key, { key: c.key, runners: 0, vcpus: v, memGb: c.mem_gb ?? null, share: v / h.vcpus!, jobs: 0, minutes: 0, billedMinutes: 0, avgJobMin: 0, p50JobMin: 0, usdPerMinFull: fullVcpuMin * v, usdPerMinEffective: 0, ownUsd: 0, github: gh.name, githubUsdPerMin: gh.usd, githubUsd: 0, names: new Set(), cpu: 0, mins: [] }).get(c.key)!;
    e.names.add(j.runner_name); e.jobs += w; e.minutes += j.m * w; e.billedMinutes += billed * w; e.cpu += j.m * v * w; cpu += j.m * v * w;
    if (cfg.exclude_jobs?.includes(j.name)) { excludedMinutes += j.m * w; continue; }
    e.mins.push([j.m, w]);
    const pay = spent.get(c.key) ?? spent.set(c.key, { minute: 0, second: 0 }).get(c.key)!;
    pay.minute += billed * w; pay.second += j.m * w;
    const ask = cfg.requests?.find((r) => labels.some((l) => l.includes(r.match)))?.vcpus ?? v, usd = billed * gh.usd;
    e.githubUsd += usd * w; sameSize += usd * w; requested += billed * githubSize(Math.min(ask, v)).usd * w;
    daily.get(j.d)!.sameSize += usd * w;
    const k = j.workflow + "|" + weekOf(j.d), g = perRun.get(k) ?? perRun.set(k, new Map()).get(k)!;
    g.set(j.run_id, (g.get(j.run_id) ?? 0) + usd * w);
  }
  // Sampling error: runs are the sampled unit; runs without jobs on this server count as zero.
  const sampled = db.prepare(`SELECT workflow, substr(created_at, 1, 10) d, count(*) N, sum(jobs_sampled) n FROM ci_runs WHERE repo=? AND created_at >= ? AND created_at < ? AND status='completed' GROUP BY 1, 2`).all(repo, from, to) as any[];
  const strata = new Map<string, { N: number; n: number }>();
  for (const r of sampled) { const k = r.workflow + "|" + weekOf(r.d), s = strata.get(k) ?? strata.set(k, { N: 0, n: 0 }).get(k)!; s.N += r.N; s.n += r.n; }
  const coverage = [...strata].map(([stratum, {N,n}]) => ({ stratum, runs: N, sampled: n }));
  const insufficient = coverage.some(s => s.sampled < s.runs && s.sampled < 2);
  let variance = 0;
  for (const [k, g] of perRun) {
    const { N, n } = strata.get(k)!, xs = [...g.values()], mean = xs.reduce((a, x) => a + x, 0) / n;
    if (n > 1) variance += n * (1 - n / N) * ((xs.reduce((a, x) => a + (x - mean) ** 2, 0) + (n - xs.length) * mean ** 2) / (n - 1));
  }
  const effective = cpu ? ownUsd / cpu : 0;
  const classes = [...m.values()].map(({ names, cpu: used, mins, ...e }) => ({ ...e, runners: names.size, ...typical(mins), usdPerMinEffective: effective * e.vcpus, ownUsd: effective * used })).sort((a, b) => b.vcpus - a.vcpus || b.minutes - a.minutes);
  const others = OTHERS.map(({ name, billing, source, note, ...p }) => {
    const usdPerMin = classes.map((c) => sizeFor({ name, billing, source, ...p }, c.vcpus)?.usd ?? null);
    return { name, billing, source, note: note ?? null, usdPerMin, usd: usdPerMin.includes(null) ? null : classes.reduce((a, c, i) => a + usdPerMin[i]! * (spent.get(c.key)?.[billing] ?? 0), 0) };
  });
  const byDay = new Map<string, number>();
  for (const r of sampled) byDay.set(r.d, (byDay.get(r.d) ?? 0) + r.n);
  return {
    host: h.match, from, to, days, vcpus: h.vcpus!, usdMonth: h.usd_month!, ownUsd, minutes: classes.reduce((a, c) => a + c.minutes, 0), jobs: classes.reduce((a, c) => a + c.jobs, 0),
    sampledRuns: sampled.reduce((a, r) => a + r.n, 0), used: cpu / (h.vcpus! * 1440 * days), classes, sameSize, requested, coverage, margin: insufficient ? null : 1.96 * Math.sqrt(variance), excludedMinutes, unsampledDays: [...byDay].filter(([, n]) => !n).map(([d]) => d).sort(), byDay: [...daily.values()],
    others, pricesChecked: PRICES_CHECKED, pricesStale: pricesStale(),
  };
}

export const BILLING = { minute: "each job rounded up to a minute", second: "by the second" };
const usd = (x: number, dp = 0) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const n0 = (x: number) => Math.round(x).toLocaleString("en-US");
const pct = (x: number) => (100 * x).toFixed(1) + "%";

export function ciSavingsMarkdown(s: Savings | null): string {
  if (!s) return `No server to compare. Declare it in ci-fleet.json: "hosts": [{ "match": "ci-host-1", "from": "2026-01-01", "vcpus": 60, "usd_month": 250 }], and give each runner class its vCPUs under "classes".`;
  const month = 365 / 12 / s.days, row = (label: string, x: number) => `| ${label} | ${usd(x)} | ${usd(x * month)} | ${usd((x - s.ownUsd) * month)} | ${(x / s.ownUsd).toFixed(1)}x |`;
  return [`${s.host}, ${s.from} to ${new Date(Date.parse(s.to) - 864e5).toISOString().slice(0, 10)}: ${n0(s.minutes)} runner minutes in ${n0(s.jobs)} jobs, for ${usd(s.ownUsd, 2)} (${usd(s.usdMonth)} a month). Assigned vCPU time was ${pct(s.used)} of the server's ${s.vcpus} vCPUs.`, "",
    "| Runner | Count | vCPU / RAM | Share of server | Minutes | Job, median / average | Our price per minute, by share | Our price per minute, effective | GitHub size | GitHub price per minute | Our cost | GitHub cost |", "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...s.classes.map((c) => `| ${c.key} | ${c.runners} | ${c.vcpus} / ${c.memGb ?? "?"} GB | ${pct(c.share)} | ${n0(c.minutes)} | ${c.p50JobMin.toFixed(1)} / ${c.avgJobMin.toFixed(1)} min | ${usd(c.usdPerMinFull, 5)} | ${usd(c.usdPerMinEffective, 5)} | ${c.github} | ${usd(c.githubUsdPerMin, 3)} | ${usd(c.ownUsd, 2)} | ${usd(c.githubUsd)} |`), "",
    "| Linux x64 list price, same vCPUs as the runner used | This period | Per month at this pace | Saved per month | Against our cost |", "|---|---|---|---|---|",
    row("GitHub", s.sameSize), ...s.others.map((p) => (p.usd == null ? `| ${p.name} | sells no runner this large | – | – | – |` : row(p.name, p.usd))), "",
    `| Price per minute | ${s.classes.map((c) => `${c.key}, ${c.vcpus} vCPU`).join(" | ")} | Billing |`, `|---|${s.classes.map(() => "---|").join("")}---|`,
    `| Our server, effective | ${s.classes.map((c) => usd(c.usdPerMinEffective, 5)).join(" | ")} | fixed monthly price |`,
    `| GitHub | ${s.classes.map((c) => usd(c.githubUsdPerMin, 3)).join(" | ")} | ${BILLING[GITHUB.billing]} |`,
    ...s.others.map((p) => `| ${p.name} | ${p.usdPerMin.map((x) => (x == null ? "–" : usd(x, 3))).join(" | ")} | ${BILLING[p.billing]} |`), "",
    `Prices read on ${s.pricesChecked}. ${s.others.map((p) => `${p.name}: ${p.note ?? ""} ${p.source}`).join(" ")}`,
    s.pricesStale ? `**These prices are more than ${PRICES_MAX_AGE_DAYS} days old.** Review config/runner-prices.json.` : "",
    `Sampled ${s.sampledRuns}/${s.coverage.reduce((a,x)=>a+x.runs,0)} completed runs. ${s.margin == null ? "Sampling uncertainty unavailable. Under-sampled workflow weeks: " + s.coverage.filter(x=>x.sampled<x.runs && x.sampled<2).map(x=>x.stratum).join(", ") : "Approximate sampling margin under representative sampling: ±"+usd(s.margin,2)+" (95%)."} ${n0(s.excludedMinutes)} minutes of excluded jobs are left out of every service's side.`,
    `Some jobs ran on a larger runner than they asked for. At the size each one asks for, GitHub would charge ${usd(s.requested)}.`,
    s.unsampledDays.length ? `No job detail for ${s.unsampledDays.join(", ")}: estimated from the rest of the week.` : "",
    "Assumes the same jobs would run for the same time everywhere. Server administration is not included. Plan fees and included usage are left out for every service."].filter((x, i, a) => x || a[i - 1]).join("\n");
}
