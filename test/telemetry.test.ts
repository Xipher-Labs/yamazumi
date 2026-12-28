import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { summarizeTelemetry } from "../src/telemetry.ts";

test("measured CPU is independent of runner limits, invalid data stays missing", () => {
  const series = { metric: { instance: "host-1" }, values: [[0, "2"], [1, "NaN"], [2, "4"], [86400, "50"]] };
  const data = { resultType: "matrix", result: [series] };
  const run = () => summarizeTelemetry({ busyCores: { status: "success", data } }, "1970-01-01T00:00:00Z", "1970-01-01T00:00:03Z");
  assert.deepEqual(run(), [{ host: "host-1", name: "busyCores", unit: "cores", samples: 2, missing: 1, gaps: 0, step: 1, aligned: true, mean: 3, p95: 4, peak: 4 }]);
  data.result.push(series);
  assert.throws(run, /one series/);
});

test("a skipped timestamp is a gap, and a ratio above 1 stays missing", () => {
  const rows = summarizeTelemetry({
    cpuPressure: { status: "success", data: { resultType: "matrix", result: [{ metric: { host: "host-1" }, values: [[0, "0.2"], [1, "1.4"], [3, "0.4"]] }] } },
  }, "1970-01-01T00:00:00Z", "1970-01-01T00:00:04Z");
  assert.equal(rows[0].gaps, 1);
  assert.equal(rows[0].missing, 1);
  assert.equal(rows[0].samples, 2);
  assert.equal(rows[0].mean, 0.30000000000000004);
});

test("ci-telemetry reads a local Prometheus export without opening a ledger", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "yz-tel-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, "signals.json");
  writeFileSync(file, JSON.stringify({
    busyCores: { status: "success", data: { resultType: "matrix", result: [{ metric: { instance: "host-1" }, values: [[0, "2"], [1, "4"]] }] } },
  }));
  const out = execFileSync(process.execPath, [new URL("../src/cli.ts", import.meta.url).pathname, "ci-telemetry", "--telemetry", file, "--from", "1970-01-01T00:00:00Z", "--to", "1970-01-01T00:00:02Z"], { encoding: "utf8" });
  const rows = JSON.parse(out);
  assert.equal(rows[0].host, "host-1");
  assert.equal(rows[0].peak, 4);
});
