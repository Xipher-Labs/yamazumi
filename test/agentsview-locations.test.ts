import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { collectAgentsview } from "../src/collectors/agentsview.ts";

test("location index replaces stale branches by exact message, preserves missing coverage and spend", t => {
  const dir = mkdtempSync(join(tmpdir(),"yz-locations-"));
  t.after(()=>rmSync(dir,{recursive:true}));
  const archive = join(dir,"sessions.db"), index = join(dir,"locations.db");
  const av = new DatabaseSync(archive);
  av.exec(`CREATE TABLE sessions(id,agent,machine,cwd,start_cwd,git_branch,parent_session_id,
    relationship_type,structured_pr_links,entrypoint,session_kind,is_automated,deleted_at);
    INSERT INTO sessions VALUES('a','claude','local','/first',NULL,'stale',NULL,NULL,NULL,NULL,NULL,0,NULL);
    CREATE TABLE messages(session_id,ordinal,timestamp,model,claude_request_id,claude_message_id,is_sidechain,token_usage,content);
    CREATE TABLE tool_calls(session_id,input_json,result_content);
    CREATE TABLE usage_events(id,session_id,model,input_tokens,output_tokens,cache_creation_input_tokens,
      cache_read_input_tokens,reasoning_tokens,cost_microdollars,dedup_key,occurred_at);`);
  for (let i=1;i<=3;i++) av.prepare("INSERT INTO messages VALUES('a',?,'2026-01-01','demo',NULL,?,0,?,NULL)")
    .run(i,"m"+i,'{"output_tokens":3}');
  av.close();
  const loc = new DatabaseSync(index);
  loc.exec(`CREATE TABLE session_locations(session_id,start_ordinal,cwd,worktree_root);
    CREATE TABLE usage_locations(session_id,message_id,start_ordinal);
    INSERT INTO session_locations VALUES ('a',1,'/second/src','/second'),('a',2,NULL,NULL);
    INSERT INTO usage_locations VALUES ('a','m1',1),('a','m2',2),('b','m3',1);`);
  loc.close();
  const db = openDb(":memory:");
  t.after(()=>db.close());
  collectAgentsview(db,archive,"test/example",()=>{});
  collectAgentsview(db,archive,"test/example",()=>{},index);
  assert.deepEqual(db.prepare("SELECT cwd,branch,output_tokens FROM llm_calls ORDER BY call_id").all()
    .map(r=>[r.cwd,r.branch,r.output_tokens]),[["/second",null,3],[null,null,3],["/first","stale",3]]);
  const extra = new DatabaseSync(index);
  extra.exec("INSERT INTO session_locations VALUES ('b',1,'/different',NULL); INSERT INTO usage_locations VALUES ('b','m1',1)");
  extra.close();
  collectAgentsview(db,archive,"test/example",()=>{},index);
  const conflict = db.prepare("SELECT cwd,branch FROM llm_calls WHERE call_id='m1'").get();
  assert.equal(conflict?.cwd,null);
  assert.equal(conflict?.branch,null);
});
