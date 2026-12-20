// Codex sessions whose rollout files are gone, recovered from Codex's own state database.
//
// Codex keeps one row per thread in `state_<n>.sqlite` (id, cwd, git branch, model, created and
// updated time, tokens_used) even after the JSONL rollout files are cleaned up. tokens_used is
// input + cached input + output (it matches the per-call sums to within 0.1% on threads that
// still have both), but the split between them is not stored. So each recovered thread becomes
// one ledger row whose split follows the same model's measured mix on threads that kept their
// per-call data (else the mix of all Codex calls). Monthly totals are close; a single change's
// cost from these rows is an estimate, and the rows carry source = 'codex-state' to say so.
//
// Read-only on Codex's files. Threads that already have per-call rows are skipped, and a
// recovered row is dropped once per-call rows for its thread appear.
import type { DatabaseSync } from "node:sqlite";
import { DatabaseSync as Sqlite } from "node:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type Mix = { input: number; cacheRead: number; output: number };
const FALLBACK: Mix = { input: 0.04, cacheRead: 0.95, output: 0.01 };

/** Newest `state_<n>.sqlite` in a Codex home. */
export function stateDbOf(home: string): string | null {
  if (!existsSync(home)) return null;
  const xs = readdirSync(home).map((f) => /^state_(\d+)\.sqlite$/.exec(f)).filter(Boolean).sort((a, b) => Number(b![1]) - Number(a![1]));
  return xs.length ? join(home, xs[0]![0]) : null;
}

type Thread = { id: string; created_at: number; updated_at: number; cwd: string; git_branch: string | null; model: string | null; tokens_used: number };

export function readThreads(paths: string[]): Map<string, Thread> {
  const out = new Map<string, Thread>();
  for (const p of paths) {
    let st: Sqlite;
    try { st = new Sqlite(p, { readOnly: true }); } catch { continue; }
    try {
      for (const t of st.prepare("SELECT id, created_at, updated_at, cwd, git_branch, model, tokens_used FROM threads WHERE tokens_used > 0").all() as Thread[]) {
        const prev = out.get(t.id);
        if (!prev || t.tokens_used > prev.tokens_used) out.set(t.id, t);
      }
    } catch { /* not a Codex state database */ } finally { st.close(); }
  }
  return out;
}

/** Token mix per model from threads that kept their per-call rows. */
export function measuredMix(db: DatabaseSync, threads: Map<string, Thread>): { byModel: Map<string, Mix>; all: Mix } {
  const acc = new Map<string, { i: number; cr: number; o: number }>(), tot = { i: 0, cr: 0, o: 0 };
  for (const r of db.prepare(`SELECT session_id, sum(input_tokens) i, sum(cache_read_tokens) cr, sum(output_tokens) o FROM llm_calls
      WHERE tool='codex' AND coalesce(source, '') <> 'codex-state' GROUP BY 1`).all() as any[]) {
    const t = threads.get(r.session_id);
    if (!t?.model) continue;
    const a = acc.get(t.model) ?? acc.set(t.model, { i: 0, cr: 0, o: 0 }).get(t.model)!;
    a.i += r.i; a.cr += r.cr; a.o += r.o; tot.i += r.i; tot.cr += r.cr; tot.o += r.o;
  }
  const mix = (a: { i: number; cr: number; o: number }): Mix => { const s = a.i + a.cr + a.o; return s ? { input: a.i / s, cacheRead: a.cr / s, output: a.o / s } : FALLBACK; };
  return { byModel: new Map([...acc].filter(([, a]) => a.i + a.cr + a.o > 1e7).map(([m, a]) => [m, mix(a)])), all: tot.i + tot.cr + tot.o ? mix(tot) : FALLBACK };
}

/** PR number named by the last directory of a path: rv-4473-r1, pr-812, review_77, pr812. */
export function prFromPath(cwd: string): number | null {
  const m = /(?:^|[-_])(?:pr|rv|review)[-_]?(\d{2,6})(?:[-_]|$)/i.exec(cwd.split("/").filter(Boolean).pop() ?? "");
  return m ? Number(m[1]) : null;
}

export function collectCodexState(db: DatabaseSync, homes: string[], repo: string | undefined, log = console.error): number {
  const paths = [...new Set(homes.map(stateDbOf).filter((p): p is string => !!p))];
  if (!paths.length) return 0;
  const threads = readThreads(paths);
  const { byModel, all } = measuredMix(db, threads);
  const have = new Set((db.prepare("SELECT DISTINCT session_id FROM llm_calls WHERE tool='codex' AND coalesce(source, '') <> 'codex-state'").all() as any[]).map((r) => r.session_id));
  const name = repo?.split("/")[1]?.toLowerCase();
  const del = db.prepare("DELETE FROM llm_calls WHERE tool='codex' AND source='codex-state' AND session_id=?");
  const up = db.prepare(`INSERT OR REPLACE INTO llm_calls (tool, call_id, session_id, ts, model, cwd, branch, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens, raw_lines, source)
    VALUES ('codex', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 'codex-state')`);
  // A review or fix checkout named after its PR (".../rv-4473-r1", ".../pr-812") is evidence for
  // that PR when the thread recorded no branch (detached checkouts).
  const ev = db.prepare(`INSERT OR REPLACE INTO session_pr_evidence(tool, session_id, repo, pr_number, kind, hits) VALUES ('codex', ?, ?, ?, 'cwd-pr', 1)`);
  let n = 0, tokens = 0;
  db.exec("BEGIN");
  for (const t of threads.values()) {
    if (have.has(t.id)) { del.run(t.id); continue; }
    if (name && !t.cwd.toLowerCase().includes(name)) continue;
    const mix = (t.model && byModel.get(t.model)) || all;
    // One row at the thread's midpoint: attribution windows see the thread where most of it ran.
    const ts = new Date(((t.created_at + Math.max(t.created_at, t.updated_at)) / 2) * 1000).toISOString();
    up.run(`thread:${t.id}`, t.id, ts, t.model ?? "codex", t.cwd, t.git_branch, Math.round(t.tokens_used * mix.input), Math.round(t.tokens_used * mix.cacheRead), Math.round(t.tokens_used * mix.output));
    const pr = repo && !t.git_branch ? prFromPath(t.cwd) : null;
    if (pr) ev.run(t.id, repo, pr);
    n++; tokens += t.tokens_used;
  }
  db.exec("COMMIT");
  log(`[codex-state] ${n} Codex threads without per-call logs recovered from ${paths.length} state database(s), ${(tokens / 1e9).toFixed(2)}B tokens (split estimated from ${byModel.size} model mix(es))`);
  return n;
}
