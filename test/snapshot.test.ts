import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { openDb } from "../src/db.ts";
import { checkpoint } from "../src/snapshot.ts";

const PRICES = new URL("./fixtures-prices.json", import.meta.url).pathname;

test("checkpoints retain the prior ledger and refuse overwrites", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-test-")), dir = join(root, "snapshot");
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE events(id INTEGER); INSERT INTO events VALUES (1)");
  const save = () => checkpoint(db, dir, "org/app", PRICES, {}, "test");
  await save();
  db.exec("INSERT INTO events VALUES (2)");
  await assert.rejects(save, /EEXIST/);
  const snapshot = new DatabaseSync(join(dir, "ledger.db"), { readOnly: true });
  assert.equal(snapshot.prepare("SELECT count(*) n FROM events").get()!.n, 1);
  snapshot.close();
  db.close();
});

test("a checkpoint manifest hashes local files and omits private paths", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-snap-")), dir = join(root, "snapshot");
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE events(id INTEGER); INSERT INTO events VALUES (1)");
  await checkpoint(db, dir, "org/app", PRICES, { periods: [] }, "abc1234");
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.equal(manifest.revision, "abc1234");
  assert.equal(manifest.repo, "org/app");
  const text = JSON.stringify(manifest);
  assert.ok(!text.includes(root) && !text.includes(PRICES) && !text.includes(tmpdir()));
  for (const file of ["ledger.db", "prices.json", "fleet.json"]) {
    assert.equal(manifest.hashes[file], createHash("sha256").update(readFileSync(join(dir, file))).digest("hex"));
  }
  await assert.rejects(() => checkpoint(db, join(root, "bad"), "org/app", PRICES, {}, "/home/example/secret"), /not a filesystem path/);
  db.close();
});

test("a checkpoint records attribution version, historical prices and observed events", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-snap-ver-")), dir = join(root, "snapshot");
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const db = openDb(join(root, "ledger.db"));
  db.prepare("INSERT INTO prs (repo, number, title, state, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?)")
    .run("org/app", 1, "Add search", "MERGED", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-02T00:00:00Z");
  db.prepare("INSERT INTO pr_events (repo, number, kind, at) VALUES (?,?,?,?)")
    .run("org/app", 1, "MergedEvent", "2026-01-02T00:00:00Z");
  await checkpoint(db, dir, "org/app", PRICES, { periods: [] }, "abc1234");
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.equal(manifest.format, 2);
  assert.equal(manifest.attributionVersion, 1);
  const history = JSON.parse(readFileSync(join(dir, "prices-history.json"), "utf8"));
  assert.equal(history.sha256, manifest.hashes["prices.json"]);
  assert.ok(history.capturedAt);
  const events = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(events.some((e) => e.kind === "pr-merged" && e.number === 1));
  assert.ok(events.some((e) => e.kind === "MergedEvent" && e.number === 1));
  const text = JSON.stringify(manifest) + readFileSync(join(dir, "events.jsonl"), "utf8");
  assert.ok(!text.includes(root) && !text.includes(PRICES));
  db.close();
});

test("replay rebuilds change costs from the checkpoint after the live ledger moves", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-replay-")), dir = join(root, "snapshot");
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const dbPath = join(root, "ledger.db");
  const db = openDb(dbPath);
  db.prepare("INSERT INTO prs (repo, number, title, state, head_ref, base_ref, created_at, merged_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run("org/app", 1, "Add search", "MERGED", "feature/search", "main", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-02T00:00:00Z");
  db.prepare("INSERT INTO sessions (tool, session_id, start_branch) VALUES (?,?,?)").run("agent", "s1", "feature/search");
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, branch, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?,?)")
    .run("agent", "c1", "s1", "2026-01-01T12:00:00Z", "model-a", "feature/search", 1e6, 0);
  const { attribute } = await import("../src/attribute.ts");
  attribute(db, "org/app");
  await checkpoint(db, dir, "org/app", PRICES, { periods: [] }, "abc1234");
  db.prepare("UPDATE llm_calls SET input_tokens = 2e6 WHERE call_id = 'c1'").run();
  db.close();
  const { replayCheckpoint } = await import("../src/snapshot.ts");
  const replayed = await replayCheckpoint(dir, "org/app", { from: "2026-01-01", to: "2026-02-01", asOf: "2026-03-01T00:00:00Z" });
  assert.equal(replayed.changes[0].direct_usd, 1);
  const live = openDb(dbPath);
  attribute(live, "org/app");
  const { exportChanges } = await import("../src/export-changes.ts");
  assert.equal(exportChanges(live, "org/app", PRICES, { from: "2026-01-01", to: "2026-02-01", asOf: "2026-03-01T00:00:00Z" })[0].direct_usd, 2);
  live.close();
});

test("replay refuses a checkpoint whose hashes no longer match", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-replay-bad-")), dir = join(root, "snapshot");
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const db = openDb(join(root, "ledger.db"));
  await checkpoint(db, dir, "org/app", PRICES, {}, "abc1234");
  db.close();
  const { writeFileSync, chmodSync } = await import("node:fs");
  chmodSync(join(dir, "prices.json"), 0o600);
  writeFileSync(join(dir, "prices.json"), "{\"models\":{}}");
  const { replayCheckpoint } = await import("../src/snapshot.ts");
  await assert.rejects(() => replayCheckpoint(dir, "org/app"), /hash/);
});

test("snapshot CLI writes a local checkpoint from a synthetic ledger", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "yz-snap-cli-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const dbPath = join(root, "ledger.db");
  openDb(dbPath).close();
  const out = join(root, "checkpoint");
  execFileSync(process.execPath, [new URL("../src/cli.ts", import.meta.url).pathname, "snapshot", "--db", dbPath, "--repo", "example/core", "--prices", PRICES, "--revision", "deadbeef", "--out", out], { encoding: "utf8" });
  const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
  assert.equal(manifest.revision, "deadbeef");
  assert.ok(!JSON.stringify(manifest).includes(dbPath));
});
