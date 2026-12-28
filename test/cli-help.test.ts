import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;

function run(args: string[]) {
  try {
    const stdout = execFileSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    return { status: 0, stdout, stderr: "" };
  } catch (e: any) {
    return { status: e.status ?? 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") };
  }
}

test("yamazumi --help prints usage and exits 0", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /usage:/);
  assert.match(r.stdout, /yamazumi collect/);
  assert.doesNotMatch(r.stderr, /ERR_PARSE_ARGS_UNKNOWN_OPTION/);
});

test("yamazumi -h prints usage and exits 0", () => {
  const r = run(["-h"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /usage:/);
});

test("yamazumi with no command still prints usage and exits 1", () => {
  const r = run([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage:/);
});
