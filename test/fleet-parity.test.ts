import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { attribute } from "../src/attribute.ts";
import { ciCapacity } from "../src/ci-capacity.ts";
import { fleetSavings } from "../src/ci-savings.ts";
import { htmlReport } from "../src/report-html.ts";
import { exploreData, exploreHtml } from "../src/explore-html.ts";

const REPO = "example/core";
const PRICES = new URL("./fixtures-prices.json", import.meta.url).pathname;

const hosts = [
  { match: "ci-host-1", from: "2026-01-05", vcpus: 8, usd_month: 365 / 12 * 8, runners: 2 },
  { match: "ci-host-10", from: "2026-01-12", vcpus: 16, usd_month: 365 / 12 * 16, runners: 2 },
];
const classes = [
  { name: "heavy", pattern: "^ci-host-1-h\\d+$", kind: "self-hosted" as const, vcpus: 4 },
  { name: "small", pattern: "^ci-host-1-s\\d+$", kind: "self-hosted" as const, vcpus: 2 },
  { name: "heavy-10", pattern: "^ci-host-10-h\\d+$", kind: "self-hosted" as const, vcpus: 8 },
];
const cfg = { hosts, classes, periods: [
  { from: "2026-01-01", to: "2026-01-12", usd_month: 100, vcpus: 8 },
  { from: "2026-01-12", usd_month: 200, vcpus: 16 },
] };

function census() {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(REPO, 1, "Merged", "MERGED", "feature/a", "main", "2026-01-05T00:00:00Z", "2026-01-05T05:00:00Z", "2026-01-05T05:00:00Z");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,1,'Test','pull_request','completed','success',?,?,?,?)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES (?,?,?,1,?,'success',?,?,?,?,'Default',0,?)");
  run.run(REPO, 1, "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T11:00:00Z", 1);
  job.run(REPO, 1, 1, "build", "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:10:00Z", "ci-host-1-h1", "[]");
  job.run(REPO, 2, 1, "lint", "2026-01-05T10:00:00Z", "2026-01-05T10:00:00Z", "2026-01-05T10:04:00Z", "ci-host-1-s1", "[]");
  run.run(REPO, 2, "2026-01-12T10:00:00Z", "2026-01-12T10:00:00Z", "2026-01-12T11:00:00Z", 1);
  job.run(REPO, 3, 2, "build", "2026-01-12T10:00:00Z", "2026-01-12T10:00:00Z", "2026-01-12T10:08:00Z", "ci-host-10-h1", "[]");
  const snap = db.prepare("INSERT INTO ci_runner_samples (repo, ts, runner, status, busy, labels) VALUES (?,?,?,?,?,?)");
  for (let i = 0; i < 60; i++) {
    const ts = new Date(Date.parse("2026-01-05T10:00:00Z") + i * 60e3).toISOString();
    snap.run(REPO, ts, "ci-host-1-h1", "online", 1, "[]");
    snap.run(REPO, ts, "ci-host-1-s1", "online", i < 30 ? 1 : 0, "[]");
    snap.run(REPO, ts, "ci-host-10-h1", "online", 1, "[]");
    snap.run(REPO, ts, "mystery-1", "online", 1, "[]");
  }
  attribute(db, REPO);
  return db;
}

test("overlapping declared hosts keep each job on the longest match", () => {
  const db = census();
  const reports = fleetSavings(db, REPO, "2026-01-05", "2026-01-13", { ...cfg, hosts: [...hosts, { match: "ci-host", from: "2026-01-05", vcpus: 4, usd_month: 10 }] });
  const byHost = Object.fromEntries(reports.map((r) => [r.host, r.result?.jobs ?? 0]));
  assert.equal(byHost["ci-host-1"], 2);
  assert.equal(byHost["ci-host-10"], 1);
  assert.equal(byHost["ci-host"], 0);
  db.close();
});

test("each host keeps its own start date across fleet periods", () => {
  const db = census();
  const reports = fleetSavings(db, REPO, "2026-01-01", "2026-01-13", cfg);
  const first = reports.find((r) => r.host === "ci-host-1")!.result!;
  const second = reports.find((r) => r.host === "ci-host-10")!.result!;
  assert.equal(first.from, "2026-01-05");
  assert.equal(second.from, "2026-01-12");
  assert.equal(first.jobs, 2);
  assert.equal(second.jobs, 1);
  db.close();
});

test("zero sampled coverage leaves that host without a savings total", () => {
  const db = census();
  db.exec("UPDATE ci_runs SET jobs_sampled=0 WHERE run_id=2");
  const reports = fleetSavings(db, REPO, "2026-01-05", "2026-01-13", cfg);
  assert.ok(reports.find((r) => r.host === "ci-host-1")!.result);
  assert.equal(reports.find((r) => r.host === "ci-host-10")!.result, null);
  db.close();
});

test("unknown snapshot sizes stay estimated on the host that ran them", () => {
  const db = census();
  const cap = ciCapacity(db, REPO, "2026-01-05", "2026-01-13", {
    ...cfg,
    hosts: [...hosts, { match: "mystery", vcpus: 4, usd_month: 10, runners: 1 }],
  });
  const known = cap.hosts.find((h) => h.host === "ci-host-1")!;
  const withUnknown = cap.hosts.find((h) => h.host === "mystery")!;
  assert.ok(known.cpuDemand.p95 != null);
  assert.doesNotMatch(known.verdict, /Estimated missing sizes/);
  assert.match(withUnknown.verdict, /Estimated missing sizes/);
  db.close();
});

test("a synthetic census reports assigned vCPUs per host, not a blended fleet", () => {
  const db = census();
  db.exec("UPDATE ci_runner_samples SET busy=1 WHERE runner LIKE 'ci-host-%'");
  const cap = ciCapacity(db, REPO, "2026-01-05", "2026-01-13", cfg);
  const a = cap.hosts.find((h) => h.host === "ci-host-1")!;
  const b = cap.hosts.find((h) => h.host === "ci-host-10")!;
  assert.equal(a.busy.p95, 2);
  assert.equal(b.busy.p95, 1);
  assert.equal(a.cpuDemand.p95, 6);
  assert.equal(b.cpuDemand.p95, 8);
  db.close();
});

test("the PDF capacity pages name every host, not only the first", () => {
  const db = census();
  const html = htmlReport(db, REPO, { from: "2026-01-05", to: "2026-01-13", prices: PRICES, fleet: cfg.periods, classes, hosts, savings: cfg });
  assert.match(html, /CI capacity · ci-host-1/);
  assert.match(html, /CI capacity · ci-host-10/);
  assert.match(html, /CI savings · ci-host-1/);
  assert.match(html, /CI savings · ci-host-10/);
  db.close();
});

test("the interactive report lists every host's savings and capacity", () => {
  const db = census();
  const d = exploreData(db, REPO, PRICES, { until: "2026-01-13", months: 1, fleet: cfg.periods, classes, savings: cfg });
  assert.deepEqual(d.savingsHosts.map((s) => s.host).sort(), ["ci-host-1", "ci-host-10"]);
  assert.ok(d.capacityHosts.some((h) => h.host === "ci-host-1"));
  assert.ok(d.capacityHosts.some((h) => h.host === "ci-host-10"));
  const html = exploreHtml(d);
  assert.match(html, /id="svhosts"/);
  assert.match(html, /id="caphosts"/);
  db.close();
});
