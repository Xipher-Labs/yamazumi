import { backup, DatabaseSync, type DatabaseSync as Db } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attribute, ATTRIBUTION_VERSION } from "./attribute.ts";
import { exportChanges, type ChangeRow } from "./export-changes.ts";

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function revisionToken(revision: string) {
  const value = revision.trim();
  if (!value) throw new Error("Supply the source revision");
  if (/[\\/]/.test(value) || value.includes("..")) throw new Error("Revision must be a source identifier, not a filesystem path");
  return value;
}

function hasTable(db: Db, name: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function observedEvents(db: Db, repo: string) {
  const events: Record<string, unknown>[] = [];
  if (hasTable(db, "prs")) {
    for (const p of db.prepare("SELECT number, created_at, merged_at, closed_at FROM prs WHERE repo=?").all(repo) as any[]) {
      if (p.created_at) events.push({ at: p.created_at, kind: "pr-created", repo, number: p.number });
      if (p.merged_at) events.push({ at: p.merged_at, kind: "pr-merged", repo, number: p.number });
      else if (p.closed_at) events.push({ at: p.closed_at, kind: "pr-closed", repo, number: p.number });
    }
  }
  if (hasTable(db, "pr_events")) {
    for (const e of db.prepare("SELECT number, kind, at FROM pr_events WHERE repo=?").all(repo) as any[]) {
      events.push({ at: e.at, kind: e.kind, repo, number: e.number });
    }
  }
  if (hasTable(db, "ci_runs")) {
    for (const r of db.prepare("SELECT run_id, created_at, conclusion FROM ci_runs WHERE repo=?").all(repo) as any[]) {
      if (r.created_at) events.push({ at: r.created_at, kind: "ci-run", repo, run_id: r.run_id, conclusion: r.conclusion ?? null });
    }
  }
  events.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.kind).localeCompare(String(b.kind)));
  return events;
}

function attributionDump(db: Db) {
  const calls = hasTable(db, "call_attr")
    ? db.prepare("SELECT tool, call_id, pr_number, rule, note FROM call_attr ORDER BY tool, call_id").all()
    : [];
  const coord = hasTable(db, "coord_alloc")
    ? db.prepare("SELECT tool, session_id, pr_number, share FROM coord_alloc ORDER BY tool, session_id, pr_number").all()
    : [];
  return { version: ATTRIBUTION_VERSION, calls, coord };
}

// Each export is a new local checkpoint. Refuse to overwrite any previous directory.
// The backup stays on disk: this command never uploads the ledger or records private paths.
export async function checkpoint(db: Db, dir: string, repo: string, prices: string, fleet: unknown, revision: string) {
  const rev = revisionToken(revision);
  if (!existsSync(prices)) throw new Error("Price book not found");
  mkdirSync(dir, { mode: 0o700 });
  const ledger = join(dir, "ledger.db");
  const started = new Date().toISOString();
  await backup(db, ledger);
  const captured = new Date().toISOString();
  const write = (name: string, data: string | Buffer) => writeFileSync(join(dir, name), data, { flag: "wx", mode: 0o400 });
  write("prices.json", readFileSync(prices));
  write("fleet.json", JSON.stringify(fleet));
  const priceHash = createHash("sha256").update(readFileSync(join(dir, "prices.json"))).digest("hex");
  write("prices-history.json", JSON.stringify({ capturedAt: captured, sha256: priceHash }, null, 2));
  write("attribution.json", JSON.stringify(attributionDump(db), null, 2));
  const events = observedEvents(db, repo);
  write("events.jsonl", events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : ""));
  const files = ["ledger.db", "prices.json", "fleet.json", "prices-history.json", "attribution.json", "events.jsonl"];
  const hashes: Record<string, string> = {};
  for (const file of files) {
    chmodSync(join(dir, file), 0o400);
    hashes[file] = await digest(join(dir, file));
  }
  write("manifest.json", JSON.stringify({
    format: 2, repo, revision: rev, attributionVersion: ATTRIBUTION_VERSION, started, captured, node: process.version, hashes,
  }, null, 2));
}

export async function replayCheckpoint(dir: string, repo: string, opts: { from?: string; to?: string; asOf?: string } = {}) {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (manifest.format !== 2) throw new Error("Unsupported checkpoint format");
  if (manifest.repo !== repo) throw new Error("Checkpoint repository does not match --repo");
  for (const [file, expected] of Object.entries(manifest.hashes as Record<string, string>)) {
    const actual = await digest(join(dir, file));
    if (actual !== expected) throw new Error("Checkpoint hash mismatch for " + file);
  }
  const tmp = mkdtempSync(join(tmpdir(), "yz-replay-"));
  try {
    const copy = join(tmp, "ledger.db");
    copyFileSync(join(dir, "ledger.db"), copy);
    chmodSync(copy, 0o600);
    const db = new DatabaseSync(copy);
    attribute(db, repo);
    const changes: ChangeRow[] = exportChanges(db, repo, join(dir, "prices.json"), opts);
    db.close();
    return {
      repo, revision: manifest.revision, attributionVersion: manifest.attributionVersion,
      pricesSha256: manifest.hashes["prices.json"], changes,
    };
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}
