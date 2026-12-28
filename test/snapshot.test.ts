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
