import type { DatabaseSync } from "node:sqlite";

export type BackfillCandidate = { repo: string; run_id: number; jobs: number };
export type BackfillReport = { dryRun: boolean; candidates: BackfillCandidate[]; updated: number };

const CANDIDATES = `SELECT r.repo, r.run_id, count(j.job_id) AS jobs
  FROM ci_runs r
  JOIN ci_jobs j ON j.repo = r.repo AND j.run_id = r.run_id
  WHERE r.jobs_sampled = 1
  GROUP BY r.repo, r.run_id
  HAVING count(j.job_id) = 100
  ORDER BY r.repo, r.run_id`;

/** Old collectors marked a run sampled after the first page of 100 jobs.
 *  Dry-run lists those candidates. Apply only resets jobs_sampled so the next collect retries. */
export function backfillExactHundredJobs(db: DatabaseSync, o: { apply?: boolean; repo?: string } = {}): BackfillReport {
  const rows = db.prepare(CANDIDATES).all() as BackfillCandidate[];
  const candidates = o.repo ? rows.filter((r) => r.repo === o.repo) : rows;
  if (!o.apply) return { dryRun: true, candidates, updated: 0 };
  const reset = db.prepare("UPDATE ci_runs SET jobs_sampled=0 WHERE repo=? AND run_id=? AND jobs_sampled=1");
  db.exec("BEGIN");
  let updated = 0;
  for (const row of candidates) updated += Number(reset.run(row.repo, row.run_id).changes);
  db.exec("COMMIT");
  return { dryRun: false, candidates, updated };
}
