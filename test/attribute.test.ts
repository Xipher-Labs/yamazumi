import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { attribute } from "../src/attribute.ts";

const REPO = "example/core";

test("work on a branch after its PR closed is not charged to that PR", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(REPO, 1, "Add search", "MERGED", "feature/search", "main", "2026-01-01T00:00:00Z", "2026-01-01T10:00:00Z", "2026-01-01T10:00:00Z");
  const call = db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES (?,?,?,?,?,?,?,?)");
  call.run("agent", "before", "s1", "2026-01-01T09:00:00Z", "m", "/w/a", "feature/search", 10);
  call.run("agent", "housekeeping", "s1", "2026-01-01T10:30:00Z", "m", "/w/a", "feature/search", 10);
  call.run("agent", "after", "s1", "2026-01-01T20:00:00Z", "m", "/w/a", "feature/search", 10);
  attribute(db, REPO);
  const rows = Object.fromEntries((db.prepare("SELECT call_id, pr_number, rule, note FROM call_attr").all() as any[]).map((r) => [r.call_id, [r.pr_number, r.rule, r.note]]));
  assert.deepEqual(rows.before, [1, "1-branch", null]);
  assert.deepEqual(rows.housekeeping, [1, "1-branch", null]);
  assert.deepEqual(rows.after, [null, "6-unattributed", "after-close"]);
});

test("an Agent-Session commit trailer ties a session without branch evidence to its PR", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(REPO, 9, "Fix parser", "MERGED", "fix/parser", "main", "2026-01-01T00:00:00Z", "2026-01-01T10:00:00Z", "2026-01-01T10:00:00Z");
  db.prepare("INSERT INTO sessions (tool, session_id) VALUES ('agent', 'sess-abc123')").run();
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES ('agent','c1','sess-abc123','2026-01-01T05:00:00Z','m','/w/main','main',10)").run();
  db.prepare("INSERT INTO pr_session_trailers (repo, number, tool, session_id) VALUES (?, 9, NULL, 'sess-abc123')").run(REPO);
  attribute(db, REPO);
  const r = db.prepare("SELECT pr_number, rule FROM call_attr WHERE call_id='c1'").get() as any;
  assert.deepEqual({ ...r }, { pr_number: 9, rule: "4-session" });
});

test("an orchestrator standing in a PR worktree is coordination, not that PR's cost", () => {
  const db = openDb(":memory:");
  const pr = db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)");
  for (let n = 1; n <= 35; n++) pr.run(REPO, n, "PR " + n, "MERGED", "feature/" + n, "main", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z");
  const ev = db.prepare("INSERT INTO session_pr_evidence (tool, session_id, repo, pr_number, kind, hits) VALUES ('agent','orch',?,?,'pr-link',1)");
  for (let n = 1; n <= 35; n++) ev.run(REPO, n);
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES ('agent','o1','orch','2026-01-02T00:00:00Z','m','/w/7','feature/7',10)").run();
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES ('agent','w1','worker','2026-01-02T00:00:00Z','m','/w/7b','feature/7',10)").run();
  attribute(db, REPO);
  const get = (id: string) => ({ ...(db.prepare("SELECT pr_number, rule FROM call_attr WHERE call_id=?").get(id) as any) });
  assert.deepEqual(get("o1"), { pr_number: null, rule: "5-coordination" });
  assert.deepEqual(get("w1"), { pr_number: 7, rule: "1-branch" });
});

test("PR numbers mentioned by a session working on another project never charge this repo", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(REPO, 45, "Docs", "MERGED", "docs/x", "main", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-02T00:00:00Z");
  db.prepare("INSERT INTO session_pr_evidence (tool, session_id, repo, pr_number, kind, hits) VALUES ('agent','other',?,45,'mention',60)").run(REPO);
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES ('agent','x1','other','2026-01-01T05:00:00Z','m','/projects/landing','codex/crm-ux',10)").run();
  attribute(db, REPO);
  assert.deepEqual({ ...(db.prepare("SELECT pr_number, rule FROM call_attr WHERE call_id='x1'").get() as any) }, { pr_number: null, rule: "6-unattributed" });
});
