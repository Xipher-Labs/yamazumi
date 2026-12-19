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
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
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
  kind TEXT NOT NULL,            -- pr-link | mention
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
  return db;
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
