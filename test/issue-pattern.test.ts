import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.ts";
import { attribute } from "../src/attribute.ts";
import { collectOrca } from "../src/collectors/orca.ts";
import { primaryIssueFromBody } from "../src/issue.ts";

const REPO = "example/core";

test("Primary issue ENG-42 is read from a pull request body", () => {
  assert.equal(primaryIssueFromBody("Summary\nPrimary issue: ENG-42\n"), "ENG-42");
  assert.equal(primaryIssueFromBody("Primary issue: #42"), "#42");
  assert.equal(primaryIssueFromBody("Primary issue: LIC-9"), "LIC-9");
  assert.equal(primaryIssueFromBody("no issue here"), null);
});

test("Orca task text records ENG-42 as an issue reference", () => {
  const dir = mkdtempSync(join(tmpdir(), "yz-orca-"));
  const orch = new DatabaseSync(join(dir, "orchestration.db"));
  orch.exec(`
    CREATE TABLE tasks (id TEXT, task_title TEXT, spec TEXT, result TEXT);
    CREATE TABLE dispatch_contexts (
      id TEXT, run_id TEXT, task_id TEXT, assignee_orca_session_id TEXT, creator_orca_session_id TEXT,
      dispatched_at TEXT, completed_at TEXT, progress_note TEXT, status TEXT);
    CREATE TABLE worker_dispatches (dispatch_id TEXT, worktree_id TEXT, updated_at TEXT);
    INSERT INTO tasks VALUES ('t1', 'Fix ENG-42', 'Work on ENG-42', NULL);
    INSERT INTO dispatch_contexts VALUES ('d1', 'r1', 't1', 'worker1', NULL, '2026-01-02T00:00:00Z', '2026-01-02T02:00:00Z', NULL, 'done');
    INSERT INTO worker_dispatches VALUES ('d1', 'wt::core', '2026-01-02T02:00:00Z');
  `);
  orch.close();
  const sess = new DatabaseSync(join(dir, "agent-session-domain.db"));
  sess.exec(`
    CREATE TABLE agent_session_records (session_id TEXT, record_json TEXT);
    INSERT INTO agent_session_records VALUES ('worker1', '{"provider":"claude","providerHandleChain":[{"handle":{"sessionId":"sess-eng"}}]}');
  `);
  sess.close();

  const db = openDb(":memory:");
  collectOrca(db, dir, () => {});
  const row = db.prepare("SELECT issue_refs FROM orca_dispatch WHERE dispatch_id='d1' AND role='worker'").get() as { issue_refs: string };
  assert.deepEqual(JSON.parse(row.issue_refs), ["ENG-42"]);
});

test("attribute links a dispatch that names ENG-42 to the PR whose primary issue is ENG-42", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at, primary_issue) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(REPO, 7, "Fix billing", "MERGED", "feature/billing", "main", "2026-01-02T00:00:00Z", "2026-01-02T05:00:00Z", "2026-01-02T05:00:00Z", "ENG-42");
  db.exec(`CREATE TABLE orca_dispatch (dispatch_id TEXT, run_id TEXT, task_id TEXT, role TEXT, tool TEXT,
    session_id TEXT, j0 REAL, j1 REAL, worktree TEXT, title TEXT, pr_refs TEXT, issue_refs TEXT, status TEXT)`);
  db.prepare("INSERT INTO orca_dispatch VALUES (?,?,?,?,?,?, julianday(?), julianday(?), ?,?,?,?,?)")
    .run("d1", "r1", "t1", "worker", "agent", "s-eng", "2026-01-02T01:00:00Z", "2026-01-02T03:00:00Z", null, "ENG-42", "[]", '["ENG-42"]', "done");
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES (?,?,?,?,?,?,?,?)")
    .run("agent", "c-eng", "s-eng", "2026-01-02T01:30:00Z", "m", "/w/other", "other", 10);
  attribute(db, REPO);
  assert.deepEqual({ ...(db.prepare("SELECT pr_number, rule FROM call_attr WHERE call_id='c-eng'").get() as object) }, { pr_number: 7, rule: "2-orca-dispatch" });
});
