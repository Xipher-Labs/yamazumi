import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { collectCodexState, prFromPath } from "../src/collectors/codex-state.ts";

test("a checkout named after its PR names the PR", () => {
  assert.equal(prFromPath("/w/campaign/cx/rv-4473-r1"), 4473);
  assert.equal(prFromPath("/w/pr-812"), 812);
  assert.equal(prFromPath("/w/review_77"), 77);
  assert.equal(prFromPath("/w/feature-2026"), null);
  assert.equal(prFromPath("/w/rv-4473-r1/src"), null); // only the last directory counts
});

test("threads without per-call logs become one estimated row each; threads with logs are skipped", () => {
  const home = mkdtempSync(join(tmpdir(), "yz-codex-"));
  const st = new DatabaseSync(join(home, "state_5.sqlite"));
  st.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, created_at INTEGER, updated_at INTEGER, cwd TEXT, git_branch TEXT, model TEXT, tokens_used INTEGER)");
  const t = st.prepare("INSERT INTO threads VALUES (?,?,?,?,?,?,?)");
  const day = Date.parse("2026-11-10T00:00:00Z") / 1000;
  t.run("kept", day, day + 3600, "/w/core", "feat/a", "m1", 1000);        // has per-call rows: calibrates the mix
  t.run("lost", day, day + 7200, "/w/core", "feat/b", "m1", 2_000_000);   // rollout gone
  t.run("review", day, day + 60, "/w/core/rv-42-r1", null, "m1", 100);   // detached review checkout
  t.run("other", day, day + 60, "/w/elsewhere", "x", "m1", 500);           // another repository
  st.close();
  const db = openDb(":memory:");
  const call = db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, source) VALUES ('codex', ?, 'kept', '2026-11-10T00:00:00Z', 'm1', ?, ?, 0, ?, 'local')");
  for (let i = 0; i < 2; i++) call.run("c" + i, 10_000_000, 80_000_000, 10_000_000); // mix 10% / 80% / 10%
  assert.equal(collectCodexState(db, [home], "example/core", () => {}), 2);
  const lost = db.prepare("SELECT * FROM llm_calls WHERE call_id='thread:lost'").get() as any;
  assert.deepEqual([lost.input_tokens, lost.cache_read_tokens, lost.output_tokens], [200_000, 1_600_000, 200_000]);
  assert.equal(lost.source, "codex-state"); assert.equal(lost.branch, "feat/b"); assert.equal(lost.ts, "2026-11-10T01:00:00.000Z");
  assert.equal((db.prepare("SELECT pr_number FROM session_pr_evidence WHERE session_id='review' AND kind='cwd-pr'").get() as any).pr_number, 42);
  // Per-call rows show up later for "lost": its estimate is dropped on the next run.
  call.run("c9", 1, 1, 1);
  db.prepare("UPDATE llm_calls SET session_id='lost' WHERE call_id='c9'").run();
  collectCodexState(db, [home], "example/core", () => {});
  assert.equal(db.prepare("SELECT count(*) n FROM llm_calls WHERE call_id='thread:lost'").get().n, 0);
});
