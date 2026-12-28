import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { ciCost } from "../src/ci-cost.ts";
import { fleetSavings, ciSavings, ciSavingsMarkdown, githubSize } from "../src/ci-savings.ts";

const REPO = "example/core";
const cfg = {
  hosts: [{ match: "ci-host-1", from: "2026-01-05", vcpus: 8, usd_month: 365 / 12 * 8 }], // USD 8 a day, USD 1 per vCPU-day
  classes: [{ name: "heavy", pattern: "^ci-host-1-h\\d+$", kind: "self-hosted" as const, vcpus: 4, mem_gb: 16 }, { name: "small", pattern: "^ci-host-1-s\\d+$", kind: "self-hosted" as const, vcpus: 2 }],
  requests: [{ match: "cap-tiny", vcpus: 1 }], exclude_jobs: ["watch"],
};

function ledger() {
  const db = openDb(":memory:");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,1,'Test','pull_request','completed','success',?,?,?,1)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES (?,?,1,1,?,'success',?,?,?,?,'Default',0,?)");
  const at = "2026-01-05T10:00:00Z";
  run.run(REPO, 1, at, at, "2026-01-05T11:00:00Z");
  job.run(REPO, 1, "build", at, at, "2026-01-05T10:09:30Z", "ci-host-1-h1", "[]");                 // 9.5 min, billed 10
  job.run(REPO, 2, "lint", at, at, "2026-01-05T10:00:30Z", "ci-host-1-s1", '["cap-tiny"]');        // 0.5 min, billed 1
  job.run(REPO, 3, "watch", at, at, "2026-01-05T10:20:00Z", "ci-host-1-s2", "[]");                 // only waits
  job.run(REPO, 4, "build", at, at, "2026-01-05T11:00:00Z", "", '["self-hosted"]');                // cancelled while queued
  return db;
}

test("GitHub sizes round up to the next one sold", () => {
  assert.equal(githubSize(1).usd, 0.002);
  assert.equal(githubSize(3).vcpus, 4);
  assert.equal(githubSize(500).vcpus, 64);
});

test("each runner costs its share of the server; GitHub bills whole minutes at the same vCPUs", () => {
  const s = ciSavings(ledger(), REPO, "2026-01-01", "2026-01-06", cfg)!, near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  assert.equal(s.from, "2026-01-05");                     // not before the server existed
  near(s.ownUsd, 8);
  const heavy = s.classes.find((c) => c.key === "heavy")!, small = s.classes.find((c) => c.key === "small")!;
  near(heavy.share, 0.5); near(small.p50JobMin, 0.5); near(small.avgJobMin, 0.5); near(heavy.usdPerMinFull, 4 / 1440); assert.equal(heavy.memGb, 16);
  assert.equal(small.runners, 2);
  near(s.classes.reduce((a, c) => a + c.ownUsd, 0), 8);   // our cost is fully assigned
  near(s.minutes, 30);
  near(s.requested, 10 * 0.012 + 0.002);                  // the tiny job asked for 1 vCPU
  near(s.sameSize, 10 * 0.012 + 0.006);                   // 4 vCPU at the 4-core price, 2 at the 2-core one
  near(s.byDay.reduce((a, d) => a + d.sameSize, 0), s.sameSize); near(heavy.githubUsd, 0.12);
  near(s.excludedMinutes, 20); near(s.margin, 0);         // every run was read
  const other = Object.fromEntries(s.others.map((p) => [p.name, p.usd!]));
  near(other.Blacksmith, 10 * 0.008 + 0.004);             // whole minutes, and never the job that only waits
  near(other.Depot, 9.5 * 0.012 + 0.5 * 0.006);           // by the second
  assert.match(ciSavingsMarkdown(s), /heavy/); assert.match(ciSavingsMarkdown(s), /\| Ubicloud \| USD 0\.004 \| USD 0\.002 \|/);
});

test("a service that sells no runner that large gets no total", () => {
  const big = { ...cfg, hosts: [{ ...cfg.hosts[0], vcpus: 64 }], classes: [{ ...cfg.classes[0], vcpus: 64 }, cfg.classes[1]] };
  const s = ciSavings(ledger(), REPO, "2026-01-01", "2026-01-06", big)!;
  assert.equal(s.others.find((p) => p.name === "Blacksmith")!.usd, null);
  assert.ok(s.others.find((p) => p.name === "Depot")!.usd! > 0);
  assert.match(ciSavingsMarkdown(s), /sells no runner this large/);
});

test("nothing to compare without a declared server or its jobs", () => {
  assert.equal(ciSavings(ledger(), REPO, "2026-01-01", "2026-01-06", {}), null);
  assert.equal(ciSavings(ledger(), REPO, "2026-01-01", "2026-01-05", cfg), null);
  assert.match(ciSavingsMarkdown(null), /ci-fleet\.json/);
});

test("jobs no runner took are not runner time", () => {
  const c = ciCost(ledger(), REPO, "2026-01-01", "2026-01-06", cfg);
  assert.equal(Math.round(c.byWeek.reduce((a, r) => a + r.runnerHours * 60, 0)), 30);
});

test("one non-census sample cannot establish variance", () => {
  const db = ledger();
  db.exec("INSERT INTO ci_runs(repo,run_id,attempt,workflow,event,status,created_at,jobs_sampled) VALUES ('example/core',2,1,'Test','push','completed','2026-01-05',0)");
  const s = ciSavings(db,REPO,"2026-01-05","2026-01-06",cfg)!;
  assert.equal(s.margin,null);
  assert.match(ciSavingsMarkdown(s),/unavailable/);
  db.close();
});

test("a host with a numeric suffix never borrows another host's jobs", () => {
  const db = ledger();
  db.exec("UPDATE ci_jobs SET runner_name='ci-host-10-h1' WHERE job_id=1");
  const reports = fleetSavings(db,REPO,"2026-01-05","2026-01-06",{
    ...cfg,hosts:[...cfg.hosts,{ ...cfg.hosts[0], match:"ci-host-10" }]
  });
  assert.deepEqual(reports.map(x=>x.result?.jobs),[2,1]);
  db.close();
});

test("a workflow week with no sampled runs leaves the margin missing", () => {
  const db = ledger();
  db.exec("INSERT INTO ci_runs(repo,run_id,attempt,workflow,event,status,created_at,jobs_sampled) VALUES ('example/core',9,1,'Lint','push','completed','2026-01-05',0)");
  const s = ciSavings(db, REPO, "2026-01-05", "2026-01-06", cfg)!;
  assert.equal(s.margin, null);
  assert.ok(s.coverage.some((c) => c.sampled === 0 && c.runs > 0));
  db.close();
});

test("a full census reports a zero sampling margin", () => {
  const db = ledger();
  db.exec("INSERT INTO ci_runs(repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES ('example/core',2,1,'Test','pull_request','completed','success','2026-01-05T12:00:00Z','2026-01-05T12:00:00Z','2026-01-05T12:10:00Z',1)");
  db.exec("INSERT INTO ci_jobs(repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES ('example/core',5,2,1,'build','success','2026-01-05T12:00:00Z','2026-01-05T12:00:00Z','2026-01-05T12:04:00Z','ci-host-1-h1','Default',0,'[]')");
  const s = ciSavings(db, REPO, "2026-01-05", "2026-01-06", cfg)!;
  assert.equal(s.margin, 0);
  assert.ok(s.coverage.every((c) => c.sampled === c.runs));
  db.close();
});

test("each savings window keeps only its own jobs", () => {
  const db = ledger();
  db.exec("INSERT INTO ci_runs(repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES ('example/core',3,1,'Test','pull_request','completed','success','2026-01-12T10:00:00Z','2026-01-12T10:00:00Z','2026-01-12T10:10:00Z',1)");
  db.exec("INSERT INTO ci_jobs(repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES ('example/core',6,3,1,'build','success','2026-01-12T10:00:00Z','2026-01-12T10:00:00Z','2026-01-12T10:08:00Z','ci-host-1-h1','Default',0,'[]')");
  const first = ciSavings(db, REPO, "2026-01-05", "2026-01-06", cfg)!;
  const second = ciSavings(db, REPO, "2026-01-12", "2026-01-13", cfg)!;
  assert.equal(first.jobs, 3);
  assert.equal(second.jobs, 1);
  db.close();
});

test("a host with no sampled jobs has no savings total", () => {
  const db = ledger();
  db.exec("UPDATE ci_runs SET jobs_sampled=0");
  assert.equal(ciSavings(db, REPO, "2026-01-05", "2026-01-06", cfg), null);
  assert.equal(fleetSavings(db, REPO, "2026-01-05", "2026-01-06", cfg)[0].result, null);
  db.close();
});
