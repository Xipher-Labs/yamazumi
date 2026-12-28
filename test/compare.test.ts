import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { buildDemo, DEMO_REPO } from "../src/demo.ts";
import { compare } from "../src/compare.ts";

test("compare counts PRs merged into the demo repository's base branch", () => {
  const db = openDb(":memory:");
  buildDemo(db, { weeks: 3, end: "2026-03-01" });
  const bases = db.prepare("SELECT DISTINCT base_ref FROM prs WHERE repo=?").all(DEMO_REPO) as { base_ref: string }[];
  assert.deepEqual(bases.map((r) => r.base_ref), ["main"]);
  const md = compare(db, DEMO_REPO, "2026-02-22T00:00:00Z", 24 * 7);
  assert.match(md, /PRs merged into main/);
  const row = md.split("\n").find((l) => l.startsWith("| PRs merged into main |"));
  assert.ok(row, md);
  const cells = row!.split("|").map((s) => s.trim()).filter(Boolean);
  assert.ok(Number(cells[1].replace(/,/g, "")) > 0, `expected merged PRs before the cut, got ${cells[1]}`);
  assert.ok(Number(cells[2].replace(/,/g, "")) > 0, `expected merged PRs after the cut, got ${cells[2]}`);
});

test("compare --base overrides the inferred merge target", () => {
  const db = openDb(":memory:");
  buildDemo(db, { weeks: 3, end: "2026-03-01" });
  const md = compare(db, DEMO_REPO, "2026-02-22T00:00:00Z", 24 * 7, "staging");
  assert.match(md, /PRs merged into staging/);
  const row = md.split("\n").find((l) => l.startsWith("| PRs merged into staging |"));
  assert.ok(row, md);
  const cells = row!.split("|").map((s) => s.trim()).filter(Boolean);
  assert.equal(Number(cells[1].replace(/,/g, "")), 0);
  assert.equal(Number(cells[2].replace(/,/g, "")), 0);
});
