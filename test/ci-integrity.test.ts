import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { collectJobs } from "../src/collectors/ci.ts";
import { compare } from "../src/compare.ts";

function fixture() {
  const db = openDb(":memory:");
  db.exec(`INSERT INTO ci_runs(repo,run_id,attempt,workflow,event,status,conclusion,created_at,updated_at,head_sha,jobs_sampled)
    VALUES ('org/app',1,1,'Test','merge_group','completed','timed_out','2026-01-05T10:00:00Z','2026-01-05T10:45:00Z','abc',0)`);
  return db;
}

function job(id: number, conclusion = "success") {
  return {
    id, run_attempt: 1, name: "test", conclusion,
    created_at: null, started_at: null, completed_at: null, runner_name: null, runner_group_name: null,
  };
}

test("partial pages stay retryable and a retry collects all attempts", async (t) => {
  const db = fixture(), old = process.env.GITHUB_TOKEN;
  t.after(() => { if (old == null) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = old; db.close(); });
  process.env.GITHUB_TOKEN = "fixture";
  const jobs = Array.from({ length: 137 }, (_, i) => job(i + 1, i === 0 ? "skipped" : "success"));
  let complete = false;
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json({
    total_count: 137, jobs: String(url).includes("&page=2") ? (complete ? jobs.slice(100) : []) : jobs.slice(0, 100),
  }));
  const collect = () => collectJobs(db, "org/app", { jobSample: 1, reserve: 0, since: "2026" });
  await assert.rejects(collect, /Incomplete/);
  assert.equal(db.prepare("SELECT jobs_sampled FROM ci_runs").get()!.jobs_sampled, 0);
  complete = true;
  await collect();
  assert.equal(db.prepare("SELECT count(*) n FROM ci_jobs").get()!.n, 137);
  assert.equal(db.prepare("SELECT conclusion FROM ci_jobs WHERE job_id=1").get()!.conclusion, "skipped");
  assert.equal(db.prepare("SELECT jobs_sampled FROM ci_runs").get()!.jobs_sampled, 1);
});

test("quota and HTTP errors leave the run pending", async (t) => {
  const db = fixture(), old = process.env.GITHUB_TOKEN;
  t.after(() => { if (old == null) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = old; db.close(); });
  process.env.GITHUB_TOKEN = "fixture";
  t.mock.method(globalThis, "fetch", async () => new Response("rate limited", { status: 403, headers: { "x-ratelimit-remaining": "0" } }));
  await assert.rejects(() => collectJobs(db, "org/app", { jobSample: 1, reserve: 0, since: "2026" }), /GitHub 403/);
  assert.equal(db.prepare("SELECT jobs_sampled FROM ci_runs").get()!.jobs_sampled, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM ci_jobs").get()!.n, 0);
});

test("a changing job count stays retryable", async (t) => {
  const db = fixture(), old = process.env.GITHUB_TOKEN;
  t.after(() => { if (old == null) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = old; db.close(); });
  process.env.GITHUB_TOKEN = "fixture";
  const jobs = Array.from({ length: 137 }, (_, i) => job(i + 1));
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json({
    total_count: String(url).includes("&page=2") ? 138 : 137,
    jobs: String(url).includes("&page=2") ? jobs.slice(100) : jobs.slice(0, 100),
  }));
  await assert.rejects(() => collectJobs(db, "org/app", { jobSample: 1, reserve: 0, since: "2026" }), /Job count changed/);
  assert.equal(db.prepare("SELECT jobs_sampled FROM ci_runs").get()!.jobs_sampled, 0);
});

test("timed out groups do not enter green latency", () => {
  const db = fixture();
  const report = () => compare(db, "org/app", "2026-01-05T10:30:00Z", 1);
  assert.doesNotMatch(report(), /green groups.*45\.0/);
  db.exec("UPDATE ci_runs SET conclusion='success'");
  assert.match(report(), /green groups.*45\.0/);
  db.close();
});

test("a group still running in the window is omitted from green latency", () => {
  const db = fixture();
  db.exec(`UPDATE ci_runs SET conclusion='success';
    INSERT INTO ci_runs(repo,run_id,attempt,workflow,event,status,conclusion,created_at,updated_at,head_sha,jobs_sampled)
    VALUES ('org/app',2,1,'Test','merge_group','in_progress',NULL,'2026-01-05T10:10:00Z','2026-01-05T10:20:00Z','abc',0)`);
  assert.doesNotMatch(compare(db, "org/app", "2026-01-05T10:30:00Z", 1), /green groups.*45\.0/);
  db.close();
});

test("runs of one SHA in different compare windows stay in their own window", () => {
  const db = openDb(":memory:");
  db.exec(`INSERT INTO ci_runs(repo,run_id,attempt,workflow,event,status,conclusion,created_at,updated_at,head_sha,jobs_sampled) VALUES
    ('org/app',1,1,'Test','merge_group','completed','success','2026-01-05T10:00:00Z','2026-01-05T10:45:00Z','abc',0),
    ('org/app',2,1,'Test','merge_group','in_progress',NULL,'2026-01-05T10:40:00Z','2026-01-05T10:50:00Z','abc',0)`);
  const md = compare(db, "org/app", "2026-01-05T10:30:00Z", 1);
  assert.match(md, /green groups.*45\.0/);
  const after = md.split("\n").find((l) => l.startsWith("| Merge groups |"));
  assert.ok(after, md);
  db.close();
});
