import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS llm_calls (
  tool TEXT NOT NULL,            -- claude-code | codex | hermes | ...
  call_id TEXT NOT NULL,         -- provider message id / synthetic id (dedupe key)
  session_id TEXT NOT NULL,
  agent_id TEXT,                 -- sub-agent id inside a session, if any
  ts TEXT NOT NULL,
  model TEXT,
  cwd TEXT,
  branch TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,  -- subset of output_tokens (breakdown only)
  raw_lines INTEGER NOT NULL DEFAULT 1,  -- transcript lines that carried this call (dup detection)
  PRIMARY KEY (tool, call_id)
);
CREATE TABLE IF NOT EXISTS sessions (
  tool TEXT NOT NULL,
  session_id TEXT NOT NULL,
  parent_session_id TEXT,
  originator TEXT,
  repo_url TEXT,
  start_cwd TEXT,
  start_branch TEXT,
  start_commit TEXT,
  source_file TEXT,
  PRIMARY KEY (tool, session_id)
);
-- PR evidence recorded by the session itself
CREATE TABLE IF NOT EXISTS session_pr_evidence (
  tool TEXT NOT NULL,
  session_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  kind TEXT NOT NULL,            -- pr-link | mention | cwd-pr
  hits INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tool, session_id, repo, pr_number, kind)
);
CREATE TABLE IF NOT EXISTS prs (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT,
  state TEXT,
  is_draft INTEGER,
  author TEXT,
  head_ref TEXT,
  base_ref TEXT,
  created_at TEXT,
  merged_at TEXT,
  closed_at TEXT,
  additions INTEGER,
  deletions INTEGER,
  changed_files INTEGER,
  commits INTEGER,
  codex_rounds INTEGER,
  reviews INTEGER,
  comments INTEGER,
  labels TEXT,
  review_tier TEXT,
  executor TEXT,
  primary_issue TEXT,
  PRIMARY KEY (repo, number)
);
CREATE TABLE IF NOT EXISTS pr_events (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL,            -- GraphQL timeline type: ReadyForReviewEvent, AddedToMergeQueueEvent, ...
  at TEXT NOT NULL,
  detail TEXT,                   -- RemovedFromMergeQueueEvent.reason
  PRIMARY KEY (repo, number, kind, at)
);
-- CI: GitHub Actions workflow runs (every run) and jobs (a deterministic sample of runs)
CREATE TABLE IF NOT EXISTS ci_runs (
  repo TEXT NOT NULL,
  run_id INTEGER NOT NULL,
  attempt INTEGER NOT NULL,      -- latest attempt; > 1 means the run was re-run
  workflow TEXT,
  event TEXT,                    -- pull_request | merge_group | push | schedule | ...
  head_branch TEXT,
  head_sha TEXT,
  pr_number INTEGER,             -- from pull_requests[] or the merge-queue branch name
  status TEXT,
  conclusion TEXT,
  created_at TEXT,
  started_at TEXT,               -- run_started_at of the latest attempt
  updated_at TEXT,
  jobs_sampled INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (repo, run_id)
);
CREATE TABLE IF NOT EXISTS ci_jobs (
  repo TEXT NOT NULL,
  job_id INTEGER NOT NULL,
  run_id INTEGER NOT NULL,
  attempt INTEGER,
  name TEXT,
  conclusion TEXT,
  created_at TEXT,               -- queued
  started_at TEXT,
  completed_at TEXT,
  runner_name TEXT,
  runner_group TEXT,
  hosted INTEGER,                -- 1 GitHub-hosted, 0 self-hosted, NULL unknown (never picked up)
  labels TEXT,
  PRIMARY KEY (repo, job_id)
);
CREATE INDEX IF NOT EXISTS ix_runs_pr ON ci_runs(repo, pr_number);
CREATE TABLE IF NOT EXISTS ci_days (repo TEXT NOT NULL, day TEXT NOT NULL, runs INTEGER, PRIMARY KEY (repo, day));
-- Snapshots of the repository's self-hosted runners (one row per runner per snapshot): exact
-- runner counts and busy runners over time, for sizing.
CREATE TABLE IF NOT EXISTS ci_runner_samples (
  repo TEXT NOT NULL, ts TEXT NOT NULL, runner TEXT NOT NULL, status TEXT, busy INTEGER, labels TEXT,
  PRIMARY KEY (repo, ts, runner)
);
-- Billed usage from the GitHub billing API (Actions minutes and storage, Copilot, ...)
CREATE TABLE IF NOT EXISTS billing_usage (
  org TEXT NOT NULL,
  month TEXT NOT NULL,           -- YYYY-MM
  product TEXT NOT NULL,
  sku TEXT NOT NULL,
  repo TEXT NOT NULL DEFAULT '',
  quantity REAL,
  unit TEXT,
  gross_usd REAL,
  net_usd REAL,                  -- after included minutes / discounts
  PRIMARY KEY (org, month, product, sku, repo)
);
-- Commit trailers "Agent-Session: [tool/]<session id>" on a PR's commits: exact session -> PR links
CREATE TABLE IF NOT EXISTS pr_session_trailers (
  repo TEXT NOT NULL, number INTEGER NOT NULL, tool TEXT, session_id TEXT NOT NULL,
  PRIMARY KEY (repo, number, session_id)
);
CREATE TABLE IF NOT EXISTS ingest_files (
  path TEXT PRIMARY KEY,
  size INTEGER,
  mtime_ms INTEGER
);
`;

export function openDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout=60000; PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Additive column migrations for databases created by earlier versions. */
function migrate(db: DatabaseSync): void {
  const cols = new Set((db.prepare("PRAGMA table_info(llm_calls)").all() as { name: string }[]).map((c) => c.name));
  const add: [string, string][] = [
    ["source", "TEXT NOT NULL DEFAULT 'log'"], // log (agent transcript) | otel (OpenTelemetry)
    ["request_id", "TEXT"],                    // provider request id, shared by both sources
    ["cost_usd", "REAL"],                      // cost reported by the agent itself (otel only)
    ["query_source", "TEXT"],                  // why the agent called the model (otel only)
    ["member", "TEXT"],                        // team mode: who pushed this call (hub only)
    ["machine", "TEXT"],                       // team mode: which machine pushed it (hub only)
  ];
  for (const [name, def] of add) if (!cols.has(name)) db.exec(`ALTER TABLE llm_calls ADD COLUMN ${name} ${def}`);
  db.exec("CREATE INDEX IF NOT EXISTS llm_calls_request ON llm_calls(tool, request_id)");
  db.exec("CREATE INDEX IF NOT EXISTS llm_calls_session ON llm_calls(tool, session_id, source)");
}

/** Skip files already ingested with the same size+mtime. */
export function fileUnchanged(db: DatabaseSync, path: string, size: number, mtimeMs: number): boolean {
  const row = db.prepare("SELECT size, mtime_ms FROM ingest_files WHERE path = ?").get(path) as
    | { size: number; mtime_ms: number }
    | undefined;
  return !!row && row.size === size && row.mtime_ms === Math.floor(mtimeMs);
}

export function markFile(db: DatabaseSync, path: string, size: number, mtimeMs: number): void {
  db.prepare("INSERT OR REPLACE INTO ingest_files(path,size,mtime_ms) VALUES (?,?,?)").run(
    path,
    size,
    Math.floor(mtimeMs),
  );
}
