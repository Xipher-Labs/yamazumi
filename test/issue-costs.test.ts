import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { issueCosts, observationEnd } from "../src/issue-costs.ts";

test("one issue includes discarded attempts, missing links stay separate and totals reconcile", () => {
  const db = openDb(":memory:");
  const repo = "example/core";
  const insert = db.prepare("INSERT INTO prs(repo, number, primary_issue) VALUES(?,?,?)");
  insert.run(repo, 1, "ENG-7");
  insert.run(repo, 2, "ENG-7");
  insert.run(repo, 3, "  ");
  insert.run(repo, 4, "#7");
  insert.run("other/core", 1, "#1");
  const rows = (["pending","discarded","kept","discarded"] as const).map((status, i) => ({
    id: "pr-" + (i+1), repo: "core", date: "2026-01-01", status, minutes: 5,
    tokens: 100, direct_usd: i+1, coordination_usd: 0.25,
  }));
  const r = issueCosts(db, repo, rows);
  assert.equal(r.issues.length, 2);
  assert.equal(r.withMerge, 1);
  assert.equal(r.linked.prs, 3);
  assert.equal(r.unlinked.usd, 3.25);
  assert.equal(r.linked.usd + r.unlinked.usd, 11);
  assert.equal(r.linked.discardedUsd, 6.5);
  assert.deepEqual(r.issues.find(i => i.issue === "ENG-7"), {
    issue: "ENG-7", prs: 2, kept: 0, pending: 1, discarded: 1, usd: 3.5, discardedUsd: 2.25,
  });
  assert.equal(issueCosts(db, repo, []).withMerge, 0);
  db.close();
});

test("an old snapshot cannot earn observation days while offline", () => {
  const db = openDb(":memory:");
  const insert = db.prepare("INSERT INTO prs(repo, number, merged_at) VALUES(?,?,?)");
  assert.equal(observationEnd(db, "example/core"), null);
  insert.run("example/core", 1, "2025-02-01T00:00:00Z");
  insert.run("other/core", 1, "2025-06-01T00:00:00Z");
  assert.equal(observationEnd(db, "example/core"), "2025-02-01T00:00:00Z");
  db.close();
});
