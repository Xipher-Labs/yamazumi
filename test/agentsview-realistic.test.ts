import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.ts";
import { attribute } from "../src/attribute.ts";
import { collectAgentsview } from "../src/collectors/agentsview.ts";

const REPO = "org/app";

function archive(path: string) {
  const av = new DatabaseSync(path);
  av.exec(`
    CREATE TABLE sessions (
      id TEXT, agent TEXT, machine TEXT, cwd TEXT, start_cwd TEXT, git_branch TEXT,
      parent_session_id TEXT, relationship_type TEXT, structured_pr_links TEXT,
      entrypoint TEXT, session_kind TEXT, is_automated INTEGER, deleted_at TEXT,
      title TEXT, started_at TEXT, ended_at TEXT
    );
    CREATE TABLE tool_calls (
      session_id TEXT, ordinal INTEGER, name TEXT, input_json TEXT, result_content TEXT
    );
    CREATE TABLE messages (
      session_id TEXT, ordinal INTEGER, timestamp TEXT, model TEXT, role TEXT,
      claude_request_id TEXT, claude_message_id TEXT, is_sidechain INTEGER,
      token_usage TEXT, content TEXT
    );
    CREATE TABLE usage_events (
      id TEXT, session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
      cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER, reasoning_tokens INTEGER,
      cost_microdollars INTEGER, dedup_key TEXT, occurred_at TEXT
    );
  `);
  return av;
}

test("a realistic agentsview archive yields per-call usage, folded sub-agents and PR mentions", (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-av-real-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const path = join(root, "sessions.db");
  const av = archive(path);
  av.exec(`
    INSERT INTO sessions VALUES
      ('claude:parent','claude','lab','/w/app','/w/app','feature/search',NULL,NULL,
       '[{"repository":"org/app","number":1},{"repository":"other/app","number":9}]',
       'cli','interactive',0,NULL,'Search work','2026-01-01T00:00:00Z','2026-01-01T02:00:00Z'),
      ('claude:child','claude','lab','/w/app','/w/app','feature/search','claude:parent','subagent','[]',
       NULL,'interactive',0,NULL,'Sub','2026-01-01T00:10:00Z','2026-01-01T00:20:00Z'),
      ('codex:coord','codex','lab','/w/app','/w/app','main',NULL,NULL,'[]',
       NULL,'interactive',0,NULL,'Campaign','2026-01-01T00:00:00Z','2026-01-01T03:00:00Z'),
      ('codex:foreign','codex','lab','/w/other','/w/other','feature/search',NULL,NULL,'[]',
       NULL,'interactive',0,NULL,'Other repo','2026-01-01T00:00:00Z','2026-01-01T01:00:00Z');
    INSERT INTO messages VALUES
      ('claude:parent',1,'2026-01-01T01:00:00Z','model-a','assistant','req-1','msg-1',0,
       '{"input_tokens":10,"output_tokens":4,"cache_read_input_tokens":1,"cache_creation_input_tokens":0,"reasoning_tokens":1}',
       'working'),
      ('claude:child',1,'2026-01-01T01:05:00Z','model-a','assistant','req-2','msg-2',1,
       '{"input_tokens":3,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}',
       'sub work'),
      ('codex:coord',1,'2026-01-01T01:10:00Z','model-a','assistant',NULL,NULL,0,
       '{"input_tokens":8,"output_tokens":8,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}',
       'dispatch'),
      ('codex:foreign',1,'2026-01-01T01:15:00Z','model-a','assistant',NULL,NULL,0,
       '{"input_tokens":5,"output_tokens":5,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}',
       'see https://github.com/org/app/pull/1');
    INSERT INTO tool_calls VALUES
      ('codex:coord',1,'shell','{"command":"gh pr view 1"}','opened'),
      ('codex:coord',2,'shell','{"command":"gh pr view 2"}','opened');
    INSERT INTO usage_events VALUES
      ('u1','codex:coord','model-a',100,100,0,0,0,NULL,'coord-total','2026-01-01T03:00:00Z');
  `);
  av.close();

  const db = openDb(":memory:");
  db.prepare("INSERT INTO sessions(tool,session_id,repo_url) VALUES ('codex','foreign','https://github.com/other/app.git')").run();
  collectAgentsview(db, path, REPO, () => {});

  const calls = db.prepare("SELECT call_id, session_id, agent_id, input_tokens, output_tokens, reasoning_tokens FROM llm_calls ORDER BY call_id").all() as any[];
  assert.deepEqual(calls.map((c) => c.call_id), ["av:codex:coord:1", "av:codex:foreign:1", "msg-1", "msg-2"]);
  const child = calls.find((c) => c.call_id === "msg-2");
  assert.equal(child.session_id, "parent");
  assert.equal(child.agent_id, "child");
  assert.equal(calls.find((c) => c.call_id === "msg-1").reasoning_tokens, 1);
  assert.equal((db.prepare("SELECT count(*) n FROM llm_calls WHERE call_id LIKE 'av:u:%'").get() as { n: number }).n, 0);

  const links = db.prepare("SELECT session_id, pr_number, kind, hits FROM session_pr_evidence ORDER BY session_id, pr_number, kind").all() as any[];
  assert.deepEqual(links.map((r) => ({ ...r })), [
    { session_id: "coord", pr_number: 1, kind: "mention", hits: 1 },
    { session_id: "coord", pr_number: 2, kind: "mention", hits: 1 },
    { session_id: "foreign", pr_number: 1, kind: "mention", hits: 1 },
    { session_id: "parent", pr_number: 1, kind: "pr-link", hits: 1 },
  ]);
  db.close();
});

test("usage_events fill sessions that have no per-message token usage", (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-av-usage-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const path = join(root, "sessions.db");
  const av = archive(path);
  av.exec(`
    INSERT INTO sessions VALUES
      ('codex:solo','codex','lab','/w/app','/w/app','feature/search',NULL,NULL,'[]',
       NULL,'interactive',0,NULL,'Solo','2026-01-01T00:00:00Z','2026-01-01T01:00:00Z');
    INSERT INTO usage_events VALUES
      ('u2','codex:solo','model-a',7,3,0,0,0,2500000,'solo-1','2026-01-01T00:30:00Z');
  `);
  av.close();
  const db = openDb(":memory:");
  collectAgentsview(db, path, REPO, () => {});
  const row = db.prepare("SELECT call_id, input_tokens, output_tokens, cost_usd FROM llm_calls").get() as any;
  assert.equal(row.call_id, "av:u:solo-1");
  assert.equal(row.input_tokens, 7);
  assert.equal(row.cost_usd, 2.5);
  db.close();
});

test("coordination splits by this repository's evidence and skips foreign sessions", (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-av-coord-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const path = join(root, "sessions.db");
  const av = archive(path);
  av.exec(`
    INSERT INTO sessions VALUES
      ('codex:coord','codex','lab','/w/app','/w/app','main',NULL,NULL,'[]',
       NULL,'interactive',0,NULL,'Campaign','2026-01-01T00:00:00Z','2026-01-01T03:00:00Z'),
      ('codex:foreign','codex','lab','/w/other','/w/other','main',NULL,NULL,'[]',
       NULL,'interactive',0,NULL,'Other','2026-01-01T00:00:00Z','2026-01-01T03:00:00Z');
    INSERT INTO messages VALUES
      ('codex:coord',1,'2026-01-01T01:10:00Z','model-a','assistant',NULL,NULL,0,
       '{"input_tokens":8,"output_tokens":8,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}', ''),
      ('codex:foreign',1,'2026-01-01T01:15:00Z','model-a','assistant',NULL,NULL,0,
       '{"input_tokens":5,"output_tokens":5,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}', '');
    INSERT INTO tool_calls VALUES
      ('codex:coord',1,'shell','{"command":"gh pr view 1"}',''),
      ('codex:coord',2,'shell','{"command":"gh pr view 2"}',''),
      ('codex:coord',3,'shell','{"command":"gh pr view 3"}',''),
      ('codex:coord',4,'shell','{"command":"gh pr view 4"}',''),
      ('codex:foreign',1,'shell','{"command":"gh pr view 1"}',''),
      ('codex:foreign',2,'shell','{"command":"gh pr view 2"}',''),
      ('codex:foreign',3,'shell','{"command":"gh pr view 3"}',''),
      ('codex:foreign',4,'shell','{"command":"gh pr view 4"}','');
  `);
  av.close();

  const db = openDb(":memory:");
  const pr = db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)");
  for (let n = 1; n <= 4; n++) pr.run(REPO, n, "PR " + n, "MERGED", "feature/" + n, "main", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z");
  db.prepare("INSERT INTO sessions(tool,session_id,repo_url) VALUES ('codex','foreign','https://github.com/other/app.git')").run();
  collectAgentsview(db, path, REPO, () => {});
  attribute(db, REPO);

  assert.equal((db.prepare("SELECT a.rule FROM call_attr a JOIN llm_calls c USING(tool, call_id) WHERE c.session_id='coord'").get() as { rule: string }).rule, "5-coordination");
  assert.deepEqual({ ...(db.prepare("SELECT a.pr_number, a.note FROM call_attr a JOIN llm_calls c USING(tool, call_id) WHERE c.session_id='foreign'").get() as object) }, { pr_number: null, note: "foreign-repo" });
  const shares = db.prepare("SELECT pr_number, share FROM coord_alloc WHERE session_id='coord' ORDER BY pr_number").all() as { pr_number: number; share: number }[];
  assert.equal(shares.length, 4);
  assert.ok(shares.every((s) => Math.abs(s.share - 0.25) < 1e-9));
  assert.equal((db.prepare("SELECT count(*) n FROM coord_alloc WHERE session_id='foreign'").get() as { n: number }).n, 0);
  db.close();
});

test("coordination allocation weights a cwd-pr link like a PR link", () => {
  const db = openDb(":memory:");
  const pr = db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)");
  for (let n = 1; n <= 13; n++) pr.run(REPO, n, "PR " + n, "MERGED", "feature/" + n, "main", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z");
  const mention = db.prepare("INSERT INTO session_pr_evidence (tool, session_id, repo, pr_number, kind, hits) VALUES ('codex','coord',?,?,'mention',1)");
  for (let n = 1; n <= 13; n++) mention.run(REPO, n);
  db.prepare("INSERT INTO session_pr_evidence (tool, session_id, repo, pr_number, kind, hits) VALUES ('codex','coord',?,1,'cwd-pr',1)").run(REPO);
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES ('codex','k1','coord','2026-01-02T00:00:00Z','m','/w/app','main',10)").run();
  attribute(db, REPO);
  assert.equal((db.prepare("SELECT rule FROM call_attr WHERE call_id='k1'").get() as { rule: string }).rule, "5-coordination");
  const shares = db.prepare("SELECT pr_number, share FROM coord_alloc WHERE session_id='coord' ORDER BY pr_number").all() as { pr_number: number; share: number }[];
  assert.ok(Math.abs(shares.find((s) => s.pr_number === 1)!.share - 11 / 23) < 1e-9);
  assert.ok(shares.filter((s) => s.pr_number !== 1).every((s) => Math.abs(s.share - 1 / 23) < 1e-9));
  db.close();
});
