import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { ciCapacity, declaredHost, hostResolver, poolOf } from "../src/ci-capacity.ts";
import { ciCost } from "../src/ci-cost.ts";
import { monthRows, monthsBack } from "../src/months.ts";
import { attribute } from "../src/attribute.ts";

const REPO = "example/core";

test("runner pools and hosts come from runner names", () => {
  assert.equal(poolOf("ci-2-m7"), "ci-2-m");
  assert.equal(poolOf("ci-2-sh12"), "ci-2-sh");
  const host = hostResolver(["ci-2-m1", "ci-2-s3", "ci-2-sh1", "box-1", "box-2"]);
  assert.equal(host("ci-2-m1"), "ci-2");          // several pools share the stem
  assert.equal(host("ci-2-sh1"), "ci-2");
  assert.equal(host("box-2"), "box");             // a single pool is its own host
  assert.equal(hostResolver(["x-a1"], [{ match: "x-a" }])("x-a1"), "x-a"); // declared hosts win
});

function ledger(snapshots: number) {
  const db = openDb(":memory:");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,1,'Test','pull_request','completed','success',?,?,?,?)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES (?,?,?,1,'j','success',?,?,?,?,'Default',0,?)");
  // Two runs, one sampled: its job (2 h on a 4-vCPU class) counts twice. Host active 10:00-12:00.
  run.run(REPO, 1, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T12:00:00Z", 1);
  run.run(REPO, 2, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T12:00:00Z", 0);
  job.run(REPO, 1, 1, "2026-01-05T09:50:00Z", "2026-01-05T10:00:00Z", "2026-01-05T12:00:00Z", "h-a1", '["self-hosted","big"]');
  // A queued job nobody picked up.
  run.run(REPO, 3, "2026-01-05T11:00:00Z", "2026-01-05T11:00:00Z", "2026-01-05T11:10:00Z", 1);
  job.run(REPO, 2, 3, "2026-01-05T11:00:00Z", null, null, null, '["self-hosted","big"]');
  run.run(REPO, 4, "2026-01-05T11:00:00Z", "2026-01-05T11:00:00Z", "2026-01-05T11:10:00Z", 0); // 4 runs, 2 sampled: scale 2
  const snap = db.prepare("INSERT INTO ci_runner_samples (repo, ts, runner, status, busy, labels) VALUES (?,?,?,?,?,'[]')");
  for (let i = 0; i < snapshots; i++) {
    const ts = new Date(Date.parse("2026-01-05T10:00:00Z") + i * 60e3).toISOString();
    for (let r = 1; r <= 4; r++) snap.run(REPO, ts, `h-a${r}`, "online", r <= (i % 10 === 0 ? 4 : 1) ? 1 : 0);
  }
  return db;
}
const cfg = { classes: [{ match: "big", vcpus: 4 }], hosts: [{ match: "h-a", vcpus: 8, usd_month: 365 / 12 * 24 }] };

test("without snapshots only the mean is reported, from sampled jobs", () => {
  const c = ciCapacity(ledger(0), REPO, "2026-01-05", "2026-01-06", cfg);
  const h = c.hosts[0];
  assert.equal(h.source, "estimate");
  assert.equal(h.busy.p95, null); assert.equal(h.need, null);
  assert.equal(Math.round(h.busy.mean * 100) / 100, 2);   // 4 runner-hours over 2 hours
  assert.equal(h.vcpusPerBusy, 4);
  assert.equal(Math.round(h.cpuDemandP95! * 100) / 100, 1); // on average: 2 busy x 4 vCPU / 8 vCPU
  assert.equal(h.waitP50Min, 10);
  assert.equal(Math.round(h.usdPerBusyRunnerHour! * 100) / 100, 0.5); // USD 2 for 2 h of host, 4 busy runner-hours
  assert.equal(c.starved[0].jobs, 2);
});

test("with snapshots, P95, peak and the sizing come from exact busy counts", () => {
  const h = ciCapacity(ledger(60), REPO, "2026-01-05", "2026-01-06", cfg).hosts[0];
  assert.equal(h.source, "snapshots");
  assert.equal(h.runnersObserved, 4);
  assert.equal(h.busy.peak, 4); assert.equal(h.busy.p50, 1);
  assert.equal(h.busy.p95, 4);                            // 6 of 60 snapshots at 4 busy
  assert.deepEqual(h.need, { runners: 5, vcpus: 20 });    // P95 at 80%: 4 / 0.8, 16 vCPU / 0.8
  assert.match(h.verdict, /CPU oversubscribed/);           // 16 vCPUs wanted of 8
});

test("each week scales by its own sampling rate", () => {
  const db = openDb(":memory:");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,1,'W','push','completed','success',?,?,?,?)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES (?,?,?,1,'j','success',?,?,?,'GitHub Actions 1','GitHub Actions',1,'[\"ubuntu-latest\"]')");
  // Week 1: 10 runs, 1 sampled. Week 2: 2 runs, 2 sampled. Every job is 1 minute.
  for (let i = 0; i < 10; i++) run.run(REPO, i + 1, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:01:00Z", i === 0 ? 1 : 0);
  job.run(REPO, 1, 1, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:01:00Z");
  for (let i = 0; i < 2; i++) { run.run(REPO, 100 + i, "2026-01-12T10:00:00Z", "2026-01-12T10:00:00Z", "2026-01-12T10:01:00Z", 1); job.run(REPO, 100 + i, 100 + i, "2026-01-12T10:00:00Z", "2026-01-12T10:00:00Z", "2026-01-12T10:01:00Z"); }
  const c = ciCost(db, REPO, "2026-01-05", "2026-01-19");
  assert.equal(Math.round(c.byWorkflow[0].runnerHours * 60), 12); // 10 + 2 minutes, not (3 x 12/3)
});

test("months: the last n calendar months, the current one to date, with coverage", () => {
  assert.deepEqual(monthsBack(3, "2026-12-21"), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(monthsBack(2, "2026-01-01"), ["2025-11", "2025-12"]);
  const db = openDb(":memory:");
  const pr = db.prepare("INSERT INTO prs (repo, number, title, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?)");
  pr.run(REPO, 1, "a", "feat/a", "main", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "2026-11-02T00:00:00Z");
  pr.run(REPO, 2, "b", "feat/b", "main", "2026-11-03T00:00:00Z", null, "2026-11-04T00:00:00Z");
  pr.run(REPO, 3, "c", "release/x", "main", "2026-11-03T00:00:00Z", "2026-11-04T00:00:00Z", "2026-11-04T00:00:00Z"); // promotion: excluded
  attribute(db, REPO);
  const [m] = monthRows(db, REPO, new URL("../config/prices.json", import.meta.url).pathname, ["2026-11"], { until: "2026-12-01" });
  assert.equal(m.days, 30); assert.equal(m.partial, false);
  assert.equal(m.opened, 2); assert.equal(m.merged, 1); assert.equal(m.closedUnmerged, 1);
  assert.equal(m.closedShare, 0.5); assert.equal(m.leadP50h, 24);
  assert.equal(m.ciCovered, false);
});

test("snapshot percentiles use concurrent assigned sizes", () => {
  const db = ledger(60);
  const h = ciCapacity(db,REPO,"2026-01-05","2026-01-06",{
    ...cfg,classes:[{name:"large",pattern:"^h-a[234]$",vcpus:8,kind:"self-hosted"}, ...cfg.classes]
  }).hosts[0];
  assert.equal(h.cpuDemand.p95,28);
  db.close();
});

test("a declared host matches a complete runner token, longest name first", () => {
  const hosts = [{ match: "ci-host-1" }, { match: "ci-host-10" }];
  assert.equal(declaredHost("ci-host-1-h1", hosts)?.match, "ci-host-1");
  assert.equal(declaredHost("ci-host-10-h1", hosts)?.match, "ci-host-10");
  assert.equal(declaredHost("xci-host-1", hosts), undefined);
});

test("unknown snapshot sizes use the host job average and say so", () => {
  const db = ledger(60);
  db.exec("UPDATE ci_runner_samples SET runner='mystery-1', labels='[]' WHERE runner='h-a4'");
  const h = ciCapacity(db, REPO, "2026-01-05", "2026-01-06", cfg).hosts[0];
  assert.match(h.verdict, /Estimated missing sizes/);
  assert.ok(h.cpuDemand.p95 != null);
  db.close();
});

test("a synthetic census of equally sized runners reports assigned vCPUs", () => {
  const db = ledger(60);
  db.exec("UPDATE ci_runner_samples SET busy=1");
  const h = ciCapacity(db, REPO, "2026-01-05", "2026-01-06", cfg).hosts[0];
  assert.equal(h.busy.p95, 4);
  assert.equal(h.cpuDemand.p95, 16);
  db.close();
});
