import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { economics, marginal, parseEconomicsInput } from "../src/economics.ts";
import type { ChangeDetail } from "../src/breakdown.ts";

const changes = [1, 2].map((number) => ({ number, status: "kept", agent_usd: number, ci_usd: 1, minutes: 5, ci_runs: 2, lines: number * 40, labels: number === 2 ? ["hotfix"] : [] } as ChangeDetail));

test("one subscription allocation, separate API equivalents and confirmed rework", () => {
  const result = economics(changes, { actualAgentUsd: 30, changes: { "2": { feature: "search", correctionOf: 1, evidence: "confirmed" } } });
  assert.deepEqual(result.rows.map((x) => x.allocated), [10, 20]);
  assert.equal(result.totals.costPerKept, 16);
  assert.equal(result.totals.apiPerKept, 1.5);
  assert.equal(result.totals.confirmedReworkApiShare, 2 / 3);
  assert.equal(result.totals.marginal, null);
  assert.equal(result.invoiceReconciled, true);
  assert.equal(result.totals.hotfixes, 1);
  assert.equal(economics(changes, { actualAgentUsd: 30 }, new Set([1])).totals.allocated, null);
  assert.equal(economics([{ ...changes[0], status: "pending" }], {}).totals.apiPerKept, null);
});

test("marginal output compares normalized rates within workload only", () => {
  const a = { stratum: "docs", agents: 2, hours: 2, kept: 6, usd: 20 };
  const points = marginal([a, { ...a, agents: 4, hours: 1, kept: 5, usd: 16 }, { ...a, stratum: "sql" }]);
  assert.equal(points[1].extraKeptPerHourPerAgent, 1);
  assert.equal(points[1].incrementalUsdPerExtraKept, 3);
  assert.equal(points[2].extraKeptPerHourPerAgent, null);
  assert.equal(points[1].causal, false);
});

test("economics input rejects unknown fields, missing evidence and overlapping windows", () => {
  assert.throws(() => parseEconomicsInput({ actualAgentUsd: 10, ledger: 10 }), /Unknown economics field/);
  assert.throws(() => parseEconomicsInput({ invoice: 10 }), /invoice must be an object/);
  assert.throws(() => parseEconomicsInput({ changes: { "2": { correctionOf: 1 } } }), /requires evidence/);
  assert.throws(() => economics(changes, { changes: { "2": { correctionOf: 9, evidence: "confirmed" } } }), /cohort/);
  assert.throws(() => marginal([
    { stratum: "docs", agents: 2, hours: 2, kept: 6, usd: 20, from: "2026-01-01", to: "2026-01-03" },
    { stratum: "docs", agents: 4, hours: 2, kept: 6, usd: 20, from: "2026-01-02", to: "2026-01-04" },
  ]), /must not overlap/);
});

test("manual economics fields are typed, and invoice lines must be labelled amounts", () => {
  assert.throws(() => parseEconomicsInput({ actualAgentUsd: "12" }), /actualAgentUsd/);
  assert.throws(() => parseEconomicsInput({ changes: { "1": { agents: "3" } } }), /agents/);
  assert.throws(() => parseEconomicsInput({ invoice: { usd: 10, lines: [{ usd: 10 }] } }), /label/);
  const parsed = parseEconomicsInput({
    actualAgentUsd: 12,
    invoice: { usd: 12, lines: [{ label: "agent seats", usd: 12 }] },
    changes: { "1": { initiative: "catalog", agents: 2 } },
  });
  assert.equal(parsed.invoice?.usd, 12);
});

test("cost figures carry measured, estimated or manual evidence labels", () => {
  const result = economics(changes, { actualAgentUsd: 30, changes: { "1": { initiative: "catalog" } } });
  assert.equal(result.rows[0].apiEvidence, "estimated");
  assert.equal(result.rows[0].allocatedEvidence, "manual");
  assert.equal(result.rows[0].ciEvidence, "estimated");
  assert.equal(result.rows[0].mappingEvidence, "manual");
  assert.equal(result.rows[1].mappingEvidence, null);
  assert.equal(economics(changes, {}).rows[0].allocatedEvidence, null);
});

test("invoice lines reconcile against cash without treating the match as cause", () => {
  const matched = economics(changes, {
    actualAgentUsd: 30,
    invoice: { usd: 30, lines: [{ label: "seats", usd: 20 }, { label: "overage", usd: 10 }] },
  });
  assert.equal(matched.invoiceReconciled, true);
  assert.equal(matched.invoice?.deltaLinesVsInvoice, 0);
  assert.equal(matched.invoice?.deltaInvoiceVsCash, 0);
  const mismatch = economics(changes, {
    actualAgentUsd: 30,
    invoice: { usd: 28, lines: [{ label: "seats", usd: 20 }] },
  });
  assert.equal(mismatch.invoiceReconciled, false);
  assert.equal(mismatch.invoice?.deltaInvoiceVsCash, -2);
  assert.equal(mismatch.invoice?.deltaLinesVsInvoice, -8);
});

test("hotfixes are detected from labels, titles and hotfix branches", () => {
  const rows = [
    { ...changes[0], title: "Add search", head_ref: "feature/search", labels: [] },
    { ...changes[1], title: "Hotfix cache stampede", head_ref: "fix/cache", labels: [] },
    { ...changes[0], number: 3, title: "Patch prod", head_ref: "hotfix/prod", labels: [] },
  ] as ChangeDetail[];
  const result = economics(rows, {});
  assert.deepEqual(result.rows.map((r) => r.hotfix), [false, true, true]);
  assert.equal(result.totals.hotfixes, 2);
  assert.equal(result.rows[1].hotfixEvidence, "measured");
});

test("economics CLI reads a synthetic ledger and keeps cash separate from API prices", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "yz-econ-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const dbPath = join(dir, "ledger.db");
  const db = openDb(dbPath);
  db.exec(`CREATE TABLE call_attr (tool TEXT, call_id TEXT, pr_number INTEGER, rule TEXT);
           CREATE TABLE coord_alloc (tool TEXT, session_id TEXT, pr_number INTEGER, share REAL);`);
  db.prepare("INSERT INTO prs (repo, number, title, state, created_at, merged_at, closed_at, labels, additions, deletions) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run("example/core", 1, "Add search", "MERGED", "2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z", "2026-01-01T01:00:00Z", "hotfix", 10, 2);
  db.prepare("INSERT INTO llm_calls (tool, call_id, session_id, ts, model, input_tokens, output_tokens) VALUES (?,?,?,?,?,?,?)")
    .run("agent", "c1", "s1", "2026-01-01T00:10:00Z", "model-a", 1e6, 0);
  db.prepare("INSERT INTO call_attr VALUES (?,?,?,?)").run("agent", "c1", 1, "1-branch");
  db.close();
  const input = join(dir, "cohort.json");
  writeFileSync(input, JSON.stringify({ actualAgentUsd: 12, changes: { "1": { initiative: "catalog", evidence: "confirmed" } } }));
  const prices = new URL("./fixtures-prices.json", import.meta.url).pathname;
  const out = execFileSync(process.execPath, [new URL("../src/cli.ts", import.meta.url).pathname, "economics", "--db", dbPath, "--repo", "example/core", "--prices", prices, "--from", "2026-01-01", "--to", "2026-02-01", "--economics", input], { encoding: "utf8" });
  const result = JSON.parse(out);
  assert.equal(result.totals.api, 1);
  assert.equal(result.totals.allocated, 12);
  assert.equal(result.invoiceReconciled, true);
  assert.equal(result.totals.hotfixes, 1);
  assert.equal(result.rows[0].model, "model-a");
});
