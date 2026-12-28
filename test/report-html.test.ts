import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { attribute } from "../src/attribute.ts";
import { htmlReport } from "../src/report-html.ts";

const PRICES = new URL("./fixtures-prices.json", import.meta.url).pathname;

test("the HTML report covers all work and escapes data from the repository", () => {
  const db = openDb(":memory:");
  const pr = db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at, labels) VALUES (?,?,?,?,?,?,?,?,?,?)");
  pr.run("example/core", 1, "Merged one", "MERGED", "feature/a", "main", "2026-01-02T00:00:00Z", "2026-01-02T05:00:00Z", "2026-01-02T05:00:00Z", "<script>x</script>");
  pr.run("example/core", 2, "Dropped one", "CLOSED", "feature/b", "main", "2026-01-03T00:00:00Z", null, "2026-01-03T05:00:00Z", "");
  const call = db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?,?,?)");
  call.run("agent", "a", "s1", "2026-01-02T01:00:00Z", "model-a", "/w/core", "feature/a", 1e6, 0);
  call.run("agent", "b", "s2", "2026-01-03T01:00:00Z", "model-a", "/w/core", "feature/b", 1e6, 0);
  attribute(db, "example/core");
  const html = htmlReport(db, "example/core", { from: "2026-01-01", to: "2026-01-08", prices: PRICES, dimensions: ["label:", "size"] });
  assert.match(html, /Where the agent spend went/);
  assert.match(html, /50\.0% of agent spend did not go into a merged change/);
  assert.ok(!html.includes("<script>x</script>"));
});

test("the HTML report renders with zero agent spend after attribution ran", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run("example/core", 1, "Merged with no agent spend", "MERGED", "feature/a", "main", "2026-01-02T00:00:00Z", "2026-01-02T05:00:00Z", "2026-01-02T05:00:00Z");
  db.prepare("INSERT INTO ci_runs (repo, run_id, attempt, workflow, event, head_branch, head_sha, pr_number, status, conclusion, created_at, started_at, updated_at, jobs_sampled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("example/core", 1, 1, "CI", "pull_request", "feature/a", "sha1", 1, "completed", "success", "2026-01-02T01:00:00Z", "2026-01-02T01:01:00Z", "2026-01-02T01:20:00Z", 1);
  db.prepare("INSERT INTO ci_jobs (repo, job_id, run_id, attempt, name, conclusion, created_at, started_at, completed_at, runner_name, runner_group, hosted, labels) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("example/core", 1, 1, 1, "test", "success", "2026-01-02T01:00:00Z", "2026-01-02T01:01:00Z", "2026-01-02T01:20:00Z", "runner-1", "Default", 0, '["self-hosted"]');
  attribute(db, "example/core");
  assert.equal((db.prepare("SELECT count(*) n FROM call_attr").get() as { n: number }).n, 0);
  const html = htmlReport(db, "example/core", { from: "2026-01-01", to: "2026-01-08", prices: PRICES });
  assert.match(html, /Pull requests opened/);
  assert.match(html, /Where the runner minutes went/);
  assert.match(html, /1 merged/);
});

test("the HTML report still errors when attribution never ran", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run("example/core", 1, "Merged", "MERGED", "feature/a", "main", "2026-01-02T00:00:00Z", "2026-01-02T05:00:00Z", "2026-01-02T05:00:00Z");
  assert.throws(() => htmlReport(db, "example/core", { from: "2026-01-01", to: "2026-01-08", prices: PRICES }), /No attribution yet/);
});
