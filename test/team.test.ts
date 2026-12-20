import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { ingest } from "../src/team.ts";
import { withSource } from "../src/ui.ts";

const call = (id: string, out: number) => ["agent", id, "s1", null, "2026-01-01T00:00:00Z", "model-a", null, null, 0, 0, 0, out, 0, 1, "log", null, null, null];

test("a member cannot overwrite another member's calls", () => {
  const db = openDb(":memory:");
  const cols = (db.prepare("PRAGMA table_info(llm_calls)").all() as any[]).length;
  assert.ok(cols >= 18);
  ingest(db, "alice", { version: 1, calls: [call("c1", 10)] } as any);
  ingest(db, "bob", { version: 1, calls: [call("c1", 999)] } as any);
  const row = db.prepare("SELECT member, output_tokens FROM llm_calls WHERE call_id='c1'").get() as any;
  assert.deepEqual({ ...row }, { member: "alice", output_tokens: 10 });
});

test("injected rows cannot close the script tag", () => {
  const html = withSource("<html><head></head><body></body></html>", [{ id: "x</script><b>", date: "2026-01-01", repo: "r", direct_usd: 0, coordination_usd: 0, tokens: 0, minutes: 0, status: "kept" }], "2026-01-02");
  assert.ok(!html.includes("</script><b>"));
  assert.ok(html.startsWith("<html><head><script>window.yzSource="));
});
