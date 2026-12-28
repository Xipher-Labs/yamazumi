import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { backfillExactHundredJobs } from "../src/ci-backfill.ts";

const REPO = "example/core";

function ledger() {
  const db = openDb(":memory:");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,status,conclusion,created_at,jobs_sampled) VALUES (?,?,1,'Test','pull_request','completed','success',?,?)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,hosted,labels) VALUES (?,?,?,1,?,'success',?,?,?,?,1,'[]')");
  const fill = (runId: number, n: number, sampled: number) => {
    run.run(REPO, runId, "2026-01-05T10:00:00Z", sampled);
    for (let i = 1; i <= n; i++) job.run(REPO, runId * 1000 + i, runId, "job-" + i, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:01:00Z", "ubuntu");
  };
  fill(1, 100, 1); // candidate: exactly 100 stored jobs and marked sampled
  fill(2, 99, 1);
  fill(3, 101, 1);
  fill(4, 100, 0); // already pending
  return db;
}

test("dry-run lists runs with exactly 100 stored jobs and does not rewrite them", () => {
  const db = ledger();
  const report = backfillExactHundredJobs(db, { apply: false });
  assert.equal(report.dryRun, true);
  assert.deepEqual(report.candidates.map((c) => c.run_id), [1]);
  assert.equal((db.prepare("SELECT jobs_sampled FROM ci_runs WHERE run_id=1").get() as { jobs_sampled: number }).jobs_sampled, 1);
  db.close();
});

test("apply marks only the exact-100 sampled runs pending", () => {
  const db = ledger();
  const report = backfillExactHundredJobs(db, { apply: true });
  assert.equal(report.dryRun, false);
  assert.equal(report.updated, 1);
  assert.equal((db.prepare("SELECT jobs_sampled FROM ci_runs WHERE run_id=1").get() as { jobs_sampled: number }).jobs_sampled, 0);
  assert.equal((db.prepare("SELECT jobs_sampled FROM ci_runs WHERE run_id=2").get() as { jobs_sampled: number }).jobs_sampled, 1);
  assert.equal((db.prepare("SELECT jobs_sampled FROM ci_runs WHERE run_id=3").get() as { jobs_sampled: number }).jobs_sampled, 1);
  db.close();
});

test("the CLI stays in dry-run unless --apply is set", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "yz-backfill-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const dbPath = join(dir, "copy.db");
  const db = ledger();
  db.exec(`ATTACH '${dbPath.replaceAll("'", "''")}' AS copy`);
  db.exec("CREATE TABLE copy.ci_runs AS SELECT * FROM ci_runs; CREATE TABLE copy.ci_jobs AS SELECT * FROM ci_jobs;");
  db.close();
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  const dry = JSON.parse(execFileSync(process.execPath, [cli, "ci-backfill-jobs", "--db", dbPath], { encoding: "utf8" }));
  assert.equal(dry.dryRun, true);
  assert.equal(dry.candidates.length, 1);
  const applied = JSON.parse(execFileSync(process.execPath, [cli, "ci-backfill-jobs", "--db", dbPath, "--apply"], { encoding: "utf8" }));
  assert.equal(applied.updated, 1);
});
