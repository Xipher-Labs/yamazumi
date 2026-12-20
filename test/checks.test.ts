import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { attribute } from "../src/attribute.ts";
import { runChecks } from "../src/checks.ts";

const REPO = "example/core";
const PRICES = new URL("./fixtures-prices.json", import.meta.url).pathname;

function ledger() {
  const db = openDb(":memory:");
  const pr = db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at, review_tier) VALUES (?,?,?,?,?,?,?,?,?,?)");
  pr.run(REPO, 1, "A", "MERGED", "feature/a", "main", "2026-01-01T00:00:00Z", "2026-01-01T10:00:00Z", "2026-01-01T10:00:00Z", "N");
  pr.run(REPO, 2, "B", "MERGED", "feature/b", "main", "2026-01-02T00:00:00Z", "2026-01-02T10:00:00Z", "2026-01-02T10:00:00Z", "N");
  const call = db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?,?,?)");
  call.run("agent", "a1", "s1", "2026-01-01T02:00:00Z", "model-a", "/w/core-a", "feature/a", 1000, 10);
  call.run("agent", "a2", "s1", "2026-01-01T20:00:00Z", "model-a", "/w/core-a", "feature/a", 1000, 10);
  call.run("agent", "b1", "s2", "2026-01-02T02:00:00Z", "model-a", "/w/core-b", "feature/b", 1000, 10);
  return db;
}

test("a clean ledger passes every invariant", () => {
  const db = ledger();
  attribute(db, REPO);
  const failed = runChecks(db, REPO, PRICES).filter((f) => f.kind === "invariant" && !f.ok);
  assert.deepEqual(failed, []);
});

test("invariants catch a duplicated attribution and a charge outside the PR window", () => {
  const db = ledger();
  attribute(db, REPO);
  db.prepare("INSERT INTO call_attr (tool, call_id, pr_number, rule, note) VALUES ('agent','b1',2,'1-branch',NULL)").run();
  db.prepare("UPDATE call_attr SET pr_number=1, rule='1-branch', note=NULL WHERE call_id='a2'").run();
  const failed = runChecks(db, REPO, PRICES).filter((f) => !f.ok).map((f) => f.check);
  assert.ok(failed.includes("every call has exactly one attribution"));
  assert.ok(failed.includes("branch and worktree charges fall inside the PR's window"));
  assert.ok(failed.includes("work after a PR closed is never charged to it"));
});
