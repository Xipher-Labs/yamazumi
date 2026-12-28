import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.ts";
import { attribute } from "../src/attribute.ts";
import { collectAgentsview } from "../src/collectors/agentsview.ts";
import { exportChanges } from "../src/export-changes.ts";

const REPO = "org/app";

test("a conflicting remote overrides a same-named branch", () => {
  const db = openDb(":memory:");
  db.exec(`INSERT INTO prs(repo,number,title,state,head_ref,base_ref,created_at)
    VALUES ('org/app',1,'Search','OPEN','feature/search','main','2026-01-01T00:00:00Z');
    INSERT INTO sessions(tool,session_id,repo_url) VALUES ('agent','a','git@github.com:other/app.git'),('agent','b','https://github.com/Org/App.git');
    INSERT INTO llm_calls(tool,call_id,session_id,ts,branch)
      SELECT tool,session_id,session_id,'2026-01-01T01:00:00Z','feature/search' FROM sessions`);
  attribute(db, "org/app");
  assert.deepEqual(db.prepare("SELECT pr_number, rule, note FROM call_attr ORDER BY call_id").all().map((x) => ({ ...x })), [
    { pr_number: null, rule: "6-unattributed", note: "foreign-repo" },
    { pr_number: 1, rule: "1-branch", note: null },
  ]);
  db.close();
});

test("without a remote, a same-named branch still attributes heuristically", () => {
  const db = openDb(":memory:");
  db.exec(`INSERT INTO prs(repo,number,title,state,head_ref,base_ref,created_at)
    VALUES ('org/app',1,'Search','OPEN','feature/search','main','2026-01-01T00:00:00Z');
    INSERT INTO sessions(tool,session_id) VALUES ('agent','c');
    INSERT INTO llm_calls(tool,call_id,session_id,ts,branch)
      VALUES ('agent','c','c','2026-01-01T01:00:00Z','feature/search')`);
  attribute(db, REPO);
  assert.deepEqual({ ...(db.prepare("SELECT pr_number, rule FROM call_attr WHERE call_id='c'").get() as object) }, { pr_number: 1, rule: "1-branch" });
  db.close();
});

test("a foreign coordinator is not allocated to this repository", () => {
  const db = openDb(":memory:");
  const pr = db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)");
  for (let n = 1; n <= 5; n++) pr.run(REPO, n, "PR " + n, "MERGED", "feature/" + n, "main", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z", "2026-01-05T00:00:00Z");
  db.prepare("INSERT INTO sessions(tool,session_id,repo_url) VALUES ('agent','coord','https://github.com/other/app.git')").run();
  const ev = db.prepare("INSERT INTO session_pr_evidence (tool, session_id, repo, pr_number, kind, hits) VALUES ('agent','coord',?,?,'pr-link',1)");
  for (let n = 1; n <= 5; n++) ev.run(REPO, n);
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, output_tokens) VALUES ('agent','k1','coord','2026-01-02T00:00:00Z','m','/w/app','feature/1',10)").run();
  attribute(db, REPO);
  assert.deepEqual({ ...(db.prepare("SELECT pr_number, rule, note FROM call_attr WHERE call_id='k1'").get() as object) }, { pr_number: null, rule: "6-unattributed", note: "foreign-repo" });
  assert.equal((db.prepare("SELECT count(*) n FROM coord_alloc").get() as { n: number }).n, 0);
  db.close();
});

test("agentsview refresh keeps a previously stored remote", (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-av-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const archive = join(root, "sessions.db");
  const av = new DatabaseSync(archive);
  av.exec(`
    CREATE TABLE sessions (
      id TEXT, agent TEXT, machine TEXT, cwd TEXT, start_cwd TEXT, git_branch TEXT,
      parent_session_id TEXT, relationship_type TEXT, structured_pr_links TEXT,
      entrypoint TEXT, session_kind TEXT, is_automated INTEGER, deleted_at TEXT
    );
    CREATE TABLE tool_calls (session_id TEXT, input_json TEXT, result_content TEXT);
    CREATE TABLE messages (
      session_id TEXT, ordinal INTEGER, timestamp TEXT, model TEXT, claude_request_id TEXT,
      claude_message_id TEXT, is_sidechain INTEGER, token_usage TEXT, content TEXT
    );
    CREATE TABLE usage_events (
      id TEXT, session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
      cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER, reasoning_tokens INTEGER,
      cost_microdollars INTEGER, dedup_key TEXT, occurred_at TEXT
    );
    INSERT INTO sessions VALUES ('sess-1','codex','lab','/w/app','/w/app','feature/search',NULL,NULL,'[]',NULL,'interactive',0,NULL);
    INSERT INTO messages VALUES ('sess-1',1,'2026-01-01T01:00:00Z','model-a',NULL,'msg-1',0,'{"input_tokens":1,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}','');
  `);
  av.close();

  const db = openDb(":memory:");
  db.prepare("INSERT INTO sessions(tool,session_id,repo_url,start_cwd,start_branch) VALUES ('codex','sess-1','https://github.com/other/app.git','/old','main')").run();
  collectAgentsview(db, archive, REPO, () => {});
  assert.equal((db.prepare("SELECT repo_url FROM sessions WHERE session_id='sess-1'").get() as { repo_url: string }).repo_url, "https://github.com/other/app.git");
  db.exec(`INSERT INTO prs(repo,number,title,state,head_ref,base_ref,created_at)
    VALUES ('org/app',1,'Search','OPEN','feature/search','main','2026-01-01T00:00:00Z')`);
  attribute(db, REPO);
  assert.deepEqual({ ...(db.prepare("SELECT pr_number, note FROM call_attr WHERE call_id='msg-1'").get() as object) }, { pr_number: null, note: "foreign-repo" });
  db.close();
});

test("export:changes rejects an invalid as-of timestamp", () => {
  const db = openDb(":memory:");
  db.exec(`CREATE TABLE call_attr (tool TEXT, call_id TEXT, pr_number INTEGER, rule TEXT);
           CREATE TABLE coord_alloc (tool TEXT, session_id TEXT, pr_number INTEGER, share REAL);`);
  assert.throws(() => exportChanges(db, REPO, new URL("./fixtures-prices.json", import.meta.url).pathname, { asOf: "not-a-date" }), /Invalid asOf/);
  db.close();
});
