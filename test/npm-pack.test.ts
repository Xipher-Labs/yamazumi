import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("package.json is ready for the first npm publish", () => {
  assert.equal(pkg.name, "yamazumi");
  assert.equal(pkg.version, "0.3.0");
  assert.equal(pkg.bin?.yamazumi, "dist/cli.js");
  assert.equal(pkg.license, "MIT");
  assert.ok(pkg.engines?.node);
  assert.ok(pkg.repository?.url);
  assert.ok(pkg.homepage);
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.length > 0);
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes("dist"));
  assert.match(String(pkg.scripts?.prepublishOnly ?? ""), /build/);
  assert.match(String(pkg.scripts?.prepublishOnly ?? ""), /test/);
});

test("npm pack includes the CLI bin and ships neither src nor test files", () => {
  const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: root, encoding: "utf8" }));
  const files = (packed[0]?.files ?? packed.files).map((f: { path: string }) => f.path);
  assert.ok(files.includes("dist/cli.js"), "packed tarball must include the yamazumi bin");
  assert.ok(files.includes("package.json"));
  assert.equal(files.filter((p: string) => p === "src" || p.startsWith("src/")).length, 0);
  assert.equal(files.filter((p: string) => p === "test" || p.startsWith("test/")).length, 0);
});

test("the changelog describes 0.1.0 as the first npm release, not a completed publish", () => {
  const log = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  assert.match(log, /first npm release/i);
  assert.doesNotMatch(log, /published to npm as `yamazumi`/);
});

test("a v* tag workflow publishes with provenance using NPM_TOKEN", () => {
  const yml = readFileSync(new URL("../.github/workflows/publish.yml", import.meta.url), "utf8");
  assert.match(yml, /tags:\s*\n\s*-\s*["']?v\*/);
  assert.match(yml, /id-token:\s*write/);
  assert.match(yml, /npm publish --provenance --access public/);
  assert.match(yml, /secrets\.NPM_TOKEN/);
  assert.match(yml, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(yml, /actions\/setup-node@[0-9a-f]{40}/);
});
