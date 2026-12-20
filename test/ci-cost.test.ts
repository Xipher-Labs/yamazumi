import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { ciCost } from "../src/ci-cost.ts";

const REPO = "example/core";
function ledger() {
  const db = openDb(":memory:");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,1,?,'pull_request','completed',?,?,?,?,1)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES (?,?,?,1,'j','success',?,?,?,?,?,?,?)");
  // hosted: 90 s job -> billed 2 minutes at 0.006
  run.run(REPO, 1, "Lint", "success", "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:02:00Z");
  job.run(REPO, 1, 1, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:01:30Z", "GitHub Actions 1", "GitHub Actions", 1, '["ubuntu-latest"]');
  // self-hosted: 30 min on a 4-vCPU class and 60 min on a 1-vCPU class, same day
  run.run(REPO, 2, "Test", "failure", "2026-01-05T11:00:00Z", "2026-01-05T11:00:00Z", "2026-01-05T12:00:00Z");
  job.run(REPO, 2, 2, "2026-01-05T11:00:00Z", "2026-01-05T11:00:00Z", "2026-01-05T11:30:00Z", "host-1", "Default", 0, '["self-hosted","big"]');
  job.run(REPO, 3, 2, "2026-01-05T11:00:00Z", "2026-01-05T11:00:00Z", "2026-01-05T12:00:00Z", "host-2", "Default", 0, '["self-hosted","small"]');
  return db;
}
const classes = [{ match: "big", vcpus: 4 }, { match: "small", vcpus: 1 }];

test("GitHub-hosted jobs are billed per started minute at the class price", () => {
  const c = ciCost(ledger(), REPO, "2026-01-05", "2026-01-06", { classes });
  const lint = c.byWorkflow.find((r) => r.key === "Lint")!;
  assert.equal(Math.round(lint.hostedUsd * 1000) / 1000, 0.012);
});

test("without fleet vCPUs the day's fleet cost is fully spread over CPU minutes", () => {
  const c = ciCost(ledger(), REPO, "2026-01-05", "2026-01-06", { classes, periods: [{ from: "2026-01-01", usd_month: 365 / 12 * 10 }] });
  assert.equal(Math.round(c.fleetUsd * 100) / 100, 10);
  const big = c.byClass.find((r) => r.key === "big")!, small = c.byClass.find((r) => r.key === "small")!;
  assert.equal(Math.round(big.cpuHours * 100) / 100, 2);           // 0.5 h x 4 vCPU
  assert.equal(Math.round((big.selfHostedUsd + small.selfHostedUsd) * 100) / 100, 10);
  assert.equal(Math.round(big.selfHostedUsd / small.selfHostedUsd * 100) / 100, 2); // 120 vs 60 CPU minutes
  assert.equal(c.idleUsd, null);
  assert.equal(Math.round(c.byWorkflow.find((r) => r.key === "Test")!.failedUsd * 100) / 100, 10);
});

test("with fleet vCPUs, CPU minutes are priced at capacity and the rest is idle", () => {
  const c = ciCost(ledger(), REPO, "2026-01-05", "2026-01-06", { classes, periods: [{ from: "2026-01-01", usd_month: 365 / 12 * 10, vcpus: 10 }] });
  // capacity: 10 vCPU x 1440 min; used 180 CPU minutes -> 1.25% utilization, USD 0.125 allocated
  assert.equal(Math.round((c.cpuUtilization ?? 0) * 10000) / 100, 1.25);
  assert.equal(Math.round((c.idleUsd ?? 0) * 1000) / 1000, 9.875);
});

test("queue health counts groups per merge and ends the window at the last data point", async () => {
  const { queueHealth } = await import("../src/queue.ts");
  const db = openDb(":memory:");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,head_sha,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,1,'CI','merge_group',?,'completed',?,?,?,?,0)");
  run.run(REPO, 1, "g1", "cancelled", "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:05:00Z");
  run.run(REPO, 2, "g2", "failure", "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:10:00Z");
  run.run(REPO, 3, "g3", "success", "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:20:00Z");
  db.prepare("INSERT INTO pr_events (repo, number, kind, at, detail) VALUES (?, 1, 'RemovedFromMergeQueueEvent', '2026-01-05T11:00:00Z', 'MERGED')").run(REPO);
  const h = queueHealth(db, REPO, "2026-01-05T09:00:00Z", "2026-01-09T00:00:00Z");
  assert.equal(h.groups, 3); assert.equal(h.merges, 1); assert.equal(h.groupsPerMerge, 3);
  assert.ok(Math.abs(h.hours - 2) < 0.01); assert.equal(Math.round(h.greenP50!), 20);
});

test("third-party runner providers are priced per vCPU from their labels; unknown prices stay unpriced", () => {
  const db = openDb(":memory:");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,1,?,'pull_request','completed','success',?,?,?,1)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES (?,?,?,1,'j','success',?,?,?,?,'Default',0,?)");
  const t0 = "2026-01-05T10:00:00Z";
  run.run(REPO, 1, "Blacksmith", t0, t0, "2026-01-05T10:10:00Z");
  job.run(REPO, 1, 1, t0, t0, "2026-01-05T10:02:30Z", "bs-1", '["blacksmith-4vcpu-ubuntu-2404"]');          // 3 billed min x 4 vCPU x 0.002
  run.run(REPO, 2, "Depot", t0, t0, "2026-01-05T10:10:00Z");
  job.run(REPO, 2, 2, t0, t0, "2026-01-05T10:02:30Z", "depot-1", '["depot-ubuntu-24.04-8"]');               // 2.5 min (per second) x 8 x 0.003
  run.run(REPO, 3, "RunsOn", t0, t0, "2026-01-05T10:10:00Z");
  job.run(REPO, 3, 3, t0, t0, "2026-01-05T10:06:00Z", "ro-1", '["runs-on=123/runner=2cpu-linux-x64"]');      // no default price
  const c = ciCost(db, REPO, "2026-01-05", "2026-01-06");
  const w = (k: string) => c.byWorkflow.find((r) => r.key === k)!;
  assert.equal(Math.round(w("Blacksmith").providerUsd * 1000) / 1000, 0.024);
  assert.equal(Math.round(w("Depot").providerUsd * 1000) / 1000, 0.06);
  assert.equal(w("RunsOn").providerUsd, 0);
  assert.equal(Math.round(w("RunsOn").unpricedHours * 10) / 10, 0.1);
  assert.ok(c.byClass.some((r) => r.key === "Blacksmith 4 vCPU"));
  assert.equal(w("Blacksmith").selfHostedUsd + w("Blacksmith").hostedUsd, 0);
});
