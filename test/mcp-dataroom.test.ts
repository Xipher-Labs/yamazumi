import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { buildDemo, DEMO_REPO } from "../src/demo.ts";
import { exportDataroom } from "../src/dataroom.ts";

const dir = mkdtempSync(join(tmpdir(), "yz-test-"));
const dbPath = join(dir, "demo.db");
const PRICES = new URL("../config/prices.json", import.meta.url).pathname;
buildDemo(openDb(dbPath), { weeks: 3, end: "2026-03-01" });

test("the demo ledger passes every attribution invariant", async () => {
  const { runChecks } = await import("../src/checks.ts");
  assert.deepEqual(runChecks(openDb(dbPath), DEMO_REPO, PRICES).filter((f) => f.kind === "invariant" && !f.ok), []);
});

test("the MCP server answers initialize, tools/list and tools/call over stdio", () => {
  const input = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "delivery_summary", arguments: { from: "2026-02-01", to: "2026-03-02" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } },
  ].map((m) => JSON.stringify(m)).join("\n") + "\n";
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  const out = execFileSync(process.execPath, [cli, "mcp", "--db", dbPath, "--repo", DEMO_REPO], { input, env: { ...process.env, NODE_NO_WARNINGS: "1" } }).toString();
  const msgs = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(msgs[0].result.protocolVersion, "2025-06-18");
  assert.ok(msgs[1].result.tools.some((t: any) => t.name === "explain_change"));
  assert.equal(msgs[2].result.isError, false);
  assert.ok(msgs[2].result.structuredContent.result.merged_prs > 0);
  assert.equal(msgs[3].error.code, -32602);
});

test("the data-room bundle's manifest hashes match its files", () => {
  const out = join(dir, "dataroom");
  exportDataroom(openDb(dbPath), DEMO_REPO, { out, from: "2026-02-01", to: "2026-03-02", prices: PRICES, pdf: () => { throw new Error("no browser in tests"); } });
  const manifest = JSON.parse(readFileSync(join(out, "MANIFEST.json"), "utf8"));
  for (const [file, hash] of Object.entries(manifest.files)) assert.equal(createHash("sha256").update(readFileSync(join(out, file))).digest("hex"), hash, file);
  assert.ok(!("report.pdf" in manifest.files));
});

test("init detects the repository from the git remote and writes config to HOME", async () => {
  const { repoFromRemote } = await import("../src/setup.ts");
  assert.equal(repoFromRemote("git@github.com:acme/app.git"), "acme/app");
  assert.equal(repoFromRemote("https://github.com/acme/app"), "acme/app");
  assert.equal(repoFromRemote("https://gitlab.com/acme/app.git"), null);
  const home = mkdtempSync(join(tmpdir(), "yz-home-"));
  const work = mkdtempSync(join(tmpdir(), "yz-work-"));
  execFileSync("git", ["init", "-q"], { cwd: work });
  execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/app.git"], { cwd: work });
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  let out = "";
  try { out = execFileSync(process.execPath, [cli, "init"], { cwd: work, env: { ...process.env, HOME: home, NODE_NO_WARNINGS: "1", GITHUB_TOKEN: "test" } }).toString(); } catch (e: any) { out = String(e.stdout); }
  assert.match(out, /GitHub repository: acme\/app/);
  assert.equal(JSON.parse(readFileSync(join(home, ".config/yamazumi/config.json"), "utf8")).repo, "acme/app");
});
