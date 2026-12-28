// CI time and cost from GitHub Actions (REST) and the GitHub billing API.
//
// Runs: every workflow run, one day at a time (the list endpoint stops at 1,000 results per
// query, so busy windows are halved until they fit). Jobs: only for a deterministic sample
// of runs (run_id % sample == 0), because jobs cost one request per run. A repo with ~2,000
// runs a day would otherwise spend its whole hourly quota on job lists.
//
// The collector stops before the token's remaining quota drops under --reserve, so a shared
// token keeps room for the people and agents that also use it.
import type { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

type Opts = { since: string; jobSample: number; reserve: number; log?: (s: string) => void };

class QuotaReserve extends Error {}

let remaining = Infinity;

async function rest(path: string, reserve: number): Promise<any> {
  if (remaining < reserve) throw new QuotaReserve(`GitHub quota at ${remaining}, under the reserve of ${reserve}`);
  const token = process.env.GITHUB_TOKEN;
  for (let attempt = 0; ; attempt++) {
    try {
      if (token) {
        const res = await fetch(`https://api.github.com/${path}`, {
          headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "yamazumi" },
          signal: AbortSignal.timeout(60_000),
        });
        remaining = Number(res.headers.get("x-ratelimit-remaining") ?? remaining);
        if (!res.ok) throw new Error(`GitHub ${res.status} ${path}: ${(await res.text()).slice(0, 200)}`);
        return await res.json();
      }
      const { stdout: out } = await run("gh", ["api", "-i", path], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 60_000 });
      const split = out.indexOf("\r\n\r\n") >= 0 ? out.indexOf("\r\n\r\n") : out.indexOf("\n\n");
      const m = /x-ratelimit-remaining:\s*(\d+)/i.exec(out.slice(0, split));
      if (m) remaining = Number(m[1]);
      return JSON.parse(out.slice(split).trim());
    } catch (e) {
      if (e instanceof QuotaReserve || attempt === 2) throw e;
    }
  }
}

const QUEUE_BRANCH = /^gh-readonly-queue\/[^/]+\/pr-(\d+)-/;

function prOf(r: any): number | null {
  if (r.pull_requests?.length) return r.pull_requests[0].number;
  const m = QUEUE_BRANCH.exec(r.head_branch ?? "");
  return m ? Number(m[1]) : null;
}

function dayList(since: string): string[] {
  const out: string[] = [];
  const end = new Date().toISOString().slice(0, 10);
  for (let d = new Date(`${since}T00:00:00Z`); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1))
    out.push(d.toISOString().slice(0, 10));
  return out;
}

export async function collectCi(db: DatabaseSync, repo: string, o: Opts) {
  const log = o.log ?? console.error;
  const upRun = db.prepare(`INSERT INTO ci_runs
    (repo,run_id,attempt,workflow,event,head_branch,head_sha,pr_number,status,conclusion,created_at,started_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(repo,run_id) DO UPDATE SET attempt=excluded.attempt, status=excluded.status,
      conclusion=excluded.conclusion, started_at=excluded.started_at, updated_at=excluded.updated_at,
      jobs_sampled=CASE WHEN excluded.attempt > ci_runs.attempt THEN 0 ELSE ci_runs.jobs_sampled END`);
  const doneDay = db.prepare("SELECT 1 FROM ci_days WHERE repo=? AND day=?");
  const markDay = db.prepare("INSERT OR REPLACE INTO ci_days(repo,day,runs) VALUES (?,?,?)");
  // A day is final two days after it ends: by then its runs have finished or been abandoned.
  const finalBefore = new Date(Date.now() - 2 * 86400e3).toISOString().slice(0, 10);

  // The list endpoint returns at most 1,000 runs per query: halve the time window until it fits.
  const fetchRange = async (start: number, end: number): Promise<number> => {
    const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";
    const created = encodeURIComponent(`${iso(start)}..${iso(end)}`);
    let n = 0;
    for (let page = 1; ; page++) {
      const j = await rest(`repos/${repo}/actions/runs?per_page=100&page=${page}&created=${created}`, o.reserve);
      if (page === 1 && j.total_count >= 1000 && end - start > 60e3) {
        const mid = start + Math.floor((end - start) / 2 / 1000) * 1000;
        return (await fetchRange(start, mid)) + (await fetchRange(mid + 1000, end));
      }
      for (const r of j.workflow_runs) {
        upRun.run(repo, r.id, r.run_attempt ?? 1, r.name, r.event, r.head_branch, r.head_sha, prOf(r), r.status,
          r.conclusion, r.created_at, r.run_started_at, r.updated_at);
        n++;
      }
      if (j.workflow_runs.length < 100 || page * 100 >= Math.min(j.total_count, 1000)) return n;
    }
  };

  try {
    for (const day of dayList(o.since)) {
      if (day < finalBefore && doneDay.get(repo, day)) continue;
      db.exec("BEGIN");
      const t0 = Date.parse(`${day}T00:00:00Z`);
      const n = await fetchRange(t0, t0 + 86400e3 - 1000);
      markDay.run(repo, day, n);
      db.exec("COMMIT");
      log(`[ci] ${day}: ${n} runs (quota ${remaining})`);
    }

    await collectJobs(db, repo, o);
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    if (!(e instanceof QuotaReserve)) throw e;
    log(`[ci] stopped: ${e.message}. Run again later to continue.`);
  }
}

/** Never mark a run complete on a partial page, quota stop or changing job list. */
async function allJobs(repo: string, id: number, reserve: number) {
  const jobs = new Map<number, any>();
  let expected: number | undefined;
  for (let page = 1; page <= 50; page++) {
    const result = await rest(`repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=100&page=${page}`, reserve);
    if (!Array.isArray(result.jobs)) throw new Error(`Incomplete job list for run ${id}: missing jobs`);
    expected ??= result.total_count;
    const before = jobs.size;
    for (const job of result.jobs) jobs.set(job.id, job);
    if (!Number.isSafeInteger(expected) || result.total_count !== expected || jobs.size > expected!)
      throw new Error(`Job count changed for run ${id}, retry collection`);
    if (jobs.size === expected) return [...jobs.values()];
    if (jobs.size === before || result.jobs.length < 100)
      throw new Error(`Incomplete job list for run ${id}: ${jobs.size}/${expected}`);
  }
  throw new Error(`Incomplete job list for run ${id}: exceeded page limit`);
}

/** Jobs of 1 completed run in `jobSample`, newest first, six requests at a time. */
export async function collectJobs(db: DatabaseSync, repo: string, o: Opts & { until?: string }) {
  const log = o.log ?? console.error;
  const upJob = db.prepare(`INSERT OR REPLACE INTO ci_jobs
    (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const pending = db.prepare(`SELECT run_id FROM ci_runs WHERE repo=? AND jobs_sampled=0 AND status='completed'
    AND run_id % ? = 0 AND created_at >= ? AND created_at < ? ORDER BY run_id DESC`).all(repo, o.jobSample, o.since, o.until ?? "9999") as { run_id: number }[];
  const mark = db.prepare("UPDATE ci_runs SET jobs_sampled=1 WHERE repo=? AND run_id=?");
  let k = 0;
  for (let i = 0; i < pending.length; i += 6) {
    const got = await Promise.allSettled(pending.slice(i, i + 6).map(async ({ run_id }) => ({ run_id, jobs: await allJobs(repo, run_id, o.reserve) })));
    db.exec("BEGIN");
    for (const r of got) {
      if (r.status === "rejected") continue;
      for (const x of r.value.jobs) {
        const labels: string[] = x.labels ?? [];
        const hosted = x.runner_name == null ? null : labels.includes("self-hosted") ? 0 : x.runner_group_name === "GitHub Actions" ? 1 : 0;
        upJob.run(repo, x.id, r.value.run_id, x.run_attempt, x.name, x.conclusion, x.created_at, x.started_at, x.completed_at,
          x.runner_name, x.runner_group_name, hosted, JSON.stringify(labels));
      }
      mark.run(repo, r.value.run_id); k++;
    }
    db.exec("COMMIT");
    const failed = got.find((r) => r.status === "rejected"); // what arrived is saved first
    if (failed) throw (failed as PromiseRejectedResult).reason;
    if (Math.floor(k / 100) > Math.floor((k - got.length) / 100)) log(`[ci] jobs for ${k}/${pending.length} sampled runs (quota ${remaining})`);
  }
  log(`[ci] jobs for ${k} sampled runs (1 in ${o.jobSample})`);
}


/** Billed usage for the repo owner's organization. Needs a token that can read org billing. */
export async function collectBilling(db: DatabaseSync, repo: string, log = console.error) {
  const org = repo.split("/")[0];
  let j: any;
  try {
    j = await rest(`orgs/${org}/settings/billing/usage`, 0);
  } catch (e) {
    log(`[billing] skipped: ${(e as Error).message.slice(0, 160)}`);
    return;
  }
  const agg = new Map<string, [string, string, string, string, number, string, number, number]>();
  for (const i of j.usageItems ?? []) {
    const k = [i.date.slice(0, 7), i.product, i.sku, i.repositoryName ?? ""].join("\t");
    const a = agg.get(k) ?? [i.date.slice(0, 7), i.product, i.sku, i.repositoryName ?? "", 0, i.unitType, 0, 0];
    a[4] += i.quantity; a[6] += i.grossAmount; a[7] += i.netAmount;
    agg.set(k, a);
  }
  const up = db.prepare(`INSERT OR REPLACE INTO billing_usage(org,month,product,sku,repo,quantity,unit,gross_usd,net_usd)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  db.exec("BEGIN");
  for (const a of agg.values()) up.run(org, ...a);
  db.exec("COMMIT");
  log(`[billing] ${agg.size} month×sku×repo rows for ${org}`);
}
