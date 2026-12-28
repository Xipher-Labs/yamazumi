import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { summarizeTelemetry } from "../src/telemetry.ts";
import { fetchPrometheusRange, alignWindow } from "../src/telemetry.ts";

test("window alignment snaps the query to the requested step", () => {
  const w = alignWindow("1970-01-01T00:00:10Z", "1970-01-01T00:01:10Z", 60);
  assert.equal(w.start, 0);
  assert.equal(w.end, 120);
  assert.equal(w.step, 60);
});

test("gaps include missing samples at the start and end of the window", () => {
  const rows = summarizeTelemetry({
    busyCores: { status: "success", data: { resultType: "matrix", result: [{ metric: { host: "host-1" }, values: [[60, "2"], [120, "4"]] }] } },
  }, "1970-01-01T00:00:00Z", "1970-01-01T00:04:00Z");
  assert.equal(rows[0].step, 60);
  assert.equal(rows[0].gaps, 2); // missing 0 and 180; 240 is the exclusive end
});

test("a live query_range fetch uses the aligned window", async (t) => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? "");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      status: "success",
      data: { resultType: "matrix", result: [{ metric: { instance: "host-1" }, values: [[0, "1"], [60, "3"]] }] },
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const data = await fetchPrometheusRange(`http://127.0.0.1:${port}`, { busyCores: "up" }, "1970-01-01T00:00:00Z", "1970-01-01T00:02:00Z", 60);
  assert.equal(data.busyCores.status, "success");
  assert.match(seen[0], /\/api\/v1\/query_range/);
  assert.match(seen[0], /start=0/);
  assert.match(seen[0], /end=120/);
  assert.match(seen[0], /step=60/);
  const rows = summarizeTelemetry(data, "1970-01-01T00:00:00Z", "1970-01-01T00:02:00Z");
  assert.equal(rows[0].peak, 3);
});

test("ci-telemetry can query a local Prometheus and still accepts a file", async (t) => {
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      status: "success",
      data: { resultType: "matrix", result: [{ metric: { host: "host-1" }, values: [[0, "2"], [60, "4"]] }] },
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const dir = mkdtempSync(join(tmpdir(), "yz-tel-live-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const queries = join(dir, "queries.json");
  writeFileSync(queries, JSON.stringify({ busyCores: "up" }));
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "ci-telemetry", "--prometheus", `http://127.0.0.1:${port}`, "--telemetry-queries", queries, "--from", "1970-01-01T00:00:00Z", "--to", "1970-01-01T00:02:00Z", "--step", "60"], { encoding: "utf8" });
  assert.equal(JSON.parse(stdout)[0].mean, 3);
});
