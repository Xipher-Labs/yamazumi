import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { changesCsv, exportChanges } from "../src/export-changes.ts";

const PRICES = new URL("./fixtures-prices.json", import.meta.url).pathname;
const REPO = "example/core";

function fixture() {
  const db = openDb(":memory:");
  db.exec(`CREATE TABLE call_attr (tool TEXT, call_id TEXT, pr_number INTEGER, rule TEXT);
           CREATE TABLE coord_alloc (tool TEXT, session_id TEXT, pr_number INTEGER, share REAL);`);
  const pr = db.prepare("INSERT INTO prs (repo, number, title, state, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?)");
  pr.run(REPO, 1, "Add search", "MERGED", "2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z", "2026-01-01T01:00:00Z");
  pr.run(REPO, 2, "Try another approach", "CLOSED", "2026-01-02T00:00:00Z", null, "2026-01-02T00:30:00Z");
  pr.run(REPO, 3, "Fix filters", "MERGED", "2026-01-03T00:00:00Z", "2026-01-03T00:20:00Z", "2026-01-03T00:20:00Z");
  pr.run(REPO, 4, "Revert \"Fix filters\" (#3)", "MERGED", "2026-01-04T00:00:00Z", "2026-01-04T00:10:00Z", "2026-01-04T00:10:00Z");
  pr.run(REPO, 5, "Recent change", "MERGED", "2026-02-20T00:00:00Z", "2026-02-20T00:05:00Z", "2026-02-20T00:05:00Z");
  pr.run(REPO, 6, "Still open", "OPEN", "2026-02-21T00:00:00Z", null, null);
  const call = db.prepare(`INSERT INTO llm_calls (tool, call_id, session_id, ts, model, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?)`);
  const attr = db.prepare("INSERT INTO call_attr VALUES (?,?,?,?)");
  call.run("agent", "c1", "s1", "2026-01-01T00:10:00Z", "model-a", 1e6, 0); attr.run("agent", "c1", 1, "1-branch");      // $1 direct to #1
  call.run("agent", "c2", "s1", "2026-01-01T00:20:00Z", "model-a", 0, 1e5); attr.run("agent", "c2", 1, "4-session");     // $1 direct to #1
  call.run("agent", "c3", "s2", "2026-01-02T00:10:00Z", "model-x", 1e6, 0); attr.run("agent", "c3", 2, "1-branch");      // unpriced
  call.run("agent", "c4", "coord", "2026-01-02T00:00:00Z", "model-a", 4e6, 0); attr.run("agent", "c4", null, "5-coordination"); // $4 coordination
  db.prepare("INSERT INTO coord_alloc VALUES (?,?,?,?)").run("agent", "coord", 1, 0.75);
  db.prepare("INSERT INTO coord_alloc VALUES (?,?,?,?)").run("agent", "coord", 2, 0.25);
  return db;
}

test("one row per resolved change with direct and allocated coordination cost", () => {
  const rows = exportChanges(fixture(), REPO, PRICES, { asOf: "2026-03-01T00:00:00Z" });
  assert.deepEqual(rows.map((r) => r.id), ["pr-1", "pr-2", "pr-3", "pr-4", "pr-5"]);
  const first = rows[0];
  assert.equal(first.direct_usd, 2);
  assert.equal(first.coordination_usd, 3);
  assert.equal(first.minutes, 60);
  assert.equal(first.tokens, 1e5);
});

test("status: closed unmerged and reverted are discarded; merged inside the window is pending", () => {
  const byId = Object.fromEntries(exportChanges(fixture(), REPO, PRICES, { asOf: "2026-03-01T00:00:00Z" }).map((r) => [r.id, r.status]));
  assert.deepEqual(byId, { "pr-1": "kept", "pr-2": "discarded", "pr-3": "discarded", "pr-4": "kept", "pr-5": "pending" });
});

test("an unpriced model is left out of the dollars instead of counted", () => {
  const two = exportChanges(fixture(), REPO, PRICES, { asOf: "2026-03-01T00:00:00Z" }).find((r) => r.id === "pr-2")!;
  assert.equal(two.direct_usd, 0);
  assert.equal(two.coordination_usd, 1);
});

test("unpriced direct and coordination calls mark the PRs they touch", () => {
  const unpricedPrs = new Set<number>();
  exportChanges(fixture(), REPO, PRICES, { asOf: "2026-03-01T00:00:00Z", unpricedPrs });
  assert.deepEqual([...unpricedPrs].sort((a, b) => a - b), [2]);
  const db = fixture();
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?)")
    .run("agent", "c5", "coord-x", "2026-01-02T00:00:00Z", "model-x", 1e6, 0);
  db.prepare("INSERT INTO call_attr VALUES (?,?,?,?)").run("agent", "c5", null, "5-coordination");
  db.prepare("INSERT INTO coord_alloc VALUES (?,?,?,?)").run("agent", "coord-x", 1, 1);
  const marked = new Set<number>();
  exportChanges(db, REPO, PRICES, { asOf: "2026-03-01T00:00:00Z", unpricedPrs: marked });
  assert.ok(marked.has(1) && marked.has(2));
  db.close();
});

test("CSV uses the web contract header", () => {
  const csv = changesCsv(exportChanges(fixture(), REPO, PRICES, { asOf: "2026-03-01T00:00:00Z" }));
  assert.equal(csv.split("\n")[0], "id,date,repo,direct_usd,coordination_usd,tokens,minutes,status");
});

test("a database without attribution gives a clear error, not a crash", () => {
  assert.throws(() => exportChanges(openDb(":memory:"), REPO, PRICES), /No attribution yet/);
});

test("promotion PRs are not counted as changes", () => {
  const db = fixture();
  db.prepare("UPDATE prs SET base_ref='staging' WHERE number IN (1,2,3,4,5)").run();
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(REPO, 7, "Promote staging", "MERGED", "staging", "main", "2026-01-05T00:00:00Z", "2026-01-05T01:00:00Z", "2026-01-05T01:00:00Z");
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(REPO, 8, "Pinned release", "MERGED", "release/2026-01-06", "main", "2026-01-06T00:00:00Z", "2026-01-06T01:00:00Z", "2026-01-06T01:00:00Z");
  const ids = exportChanges(db, REPO, PRICES, { asOf: "2026-03-01T00:00:00Z" }).map((r) => r.id);
  assert.ok(!ids.includes("pr-7") && !ids.includes("pr-8"));
});

test("historical exports cannot see tomorrow's revert", () => {
  const db = fixture();
  const rows = exportChanges(db, REPO, PRICES, { asOf: "2026-01-03T12:00:00Z" });
  assert.deepEqual(rows.map(r => r.id), ["pr-1","pr-2","pr-3"]);
  assert.equal(rows.at(-1)?.status, "pending");
  assert.equal(exportChanges(db, REPO, PRICES, { to: "2026-01-03T00:20:00Z" }).length, 2);
  db.close();
});
