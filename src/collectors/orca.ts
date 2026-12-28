// Orca orchestrator (read-only): task -> dispatch -> worker session -> provider session.
//
// Sources (opened read-only, never written):
//   orchestration.db      tasks, dispatch_contexts (assignee/creator Orca session, window),
//                         worker_dispatches (worktree)
//   agent-session-domain.db  agent_session_records: Orca session -> provider session id
//                            (Codex threadId / Claude sessionId)
//
// A worker session can serve several tasks over time, so evidence is (session, time window),
// not just session. Task text (title/spec/progress/result) carries the PR or issue reference.
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { issueRefRes } from "../issue.ts";

const PR_RES = [/pull\/(\d{2,6})\b/g, /\bPR[\s#:]*?(\d{3,6})\b/gi, /--pr[ =](\d{3,6})\b/g];

function refs(text: string, res: RegExp[]): string[] {
  const out = new Map<string, number>();
  for (const re of res) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) out.set(m[1], (out.get(m[1]) ?? 0) + 1);
  }
  return [...out.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
}

const orcaKey = (sid: string) => (sid.includes("_") ? sid.split("_").slice(1).join("-") : sid);

export function collectOrca(db: DatabaseSync, orcaDir: string, log = console.error, issuePattern?: string) {
  const ISSUE_RES = issueRefRes(issuePattern);
  const orchPath = join(orcaDir, "orchestration.db");
  const sessPath = join(orcaDir, "agent-session-domain.db");
  if (!existsSync(orchPath) || !existsSync(sessPath)) { log("[orca] databases not found, skipping"); return; }
  const orch = new DatabaseSync(orchPath, { readOnly: true });
  const sess = new DatabaseSync(sessPath, { readOnly: true });

  // Orca session -> provider sessions
  const map = new Map<string, { tool: string; id: string }[]>();
  for (const r of sess.prepare("SELECT session_id, record_json FROM agent_session_records").all() as any[]) {
    let j: any;
    try { j = JSON.parse(r.record_json); } catch { continue; }
    const tool = j.provider === "claude" ? "claude-code" : j.provider;
    for (const h of j.providerHandleChain ?? []) {
      const id = h.handle?.threadId ?? h.handle?.sessionId;
      if (!id) continue;
      const k = orcaKey(r.session_id);
      const list = map.get(k) ?? [];
      if (!list.some((x) => x.id === id)) list.push({ tool, id });
      map.set(k, list);
    }
  }

  db.exec(`DROP TABLE IF EXISTS orca_dispatch;
    CREATE TABLE orca_dispatch (
      dispatch_id TEXT, run_id TEXT, task_id TEXT, role TEXT, tool TEXT, session_id TEXT,
      j0 REAL, j1 REAL, worktree TEXT, title TEXT, pr_refs TEXT, issue_refs TEXT, status TEXT);`);
  const ins = db.prepare(`INSERT INTO orca_dispatch VALUES (?,?,?,?,?,?,julianday(?),julianday(?),?,?,?,?,?)`);
  const rows = orch.prepare(`
    SELECT d.id, d.run_id, d.task_id, d.assignee_orca_session_id a, d.creator_orca_session_id c,
      d.dispatched_at t0, coalesce(d.completed_at, w.updated_at, datetime(d.dispatched_at, '+12 hours')) t1,
      w.worktree_id, t.task_title, t.spec, d.progress_note, t.result, d.status
    FROM dispatch_contexts d
    JOIN tasks t ON t.id = d.task_id
    LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id`).all() as any[];
  let mapped = 0;
  db.exec("BEGIN");
  for (const r of rows) {
    const text = [r.task_title, r.spec, r.progress_note, r.result].filter(Boolean).join("\n");
    const prRefs = JSON.stringify(refs(text, PR_RES));
    const issueRefs = JSON.stringify(refs(text, ISSUE_RES));
    const wt = r.worktree_id ? String(r.worktree_id).split("::").pop() : null;
    for (const [role, oid] of [["worker", r.a], ["coordinator", r.c]] as const) {
      for (const p of (oid && map.get(oid)) || []) {
        ins.run(r.id, r.run_id, r.task_id, role, p.tool, p.id, r.t0, r.t1, wt, r.task_title?.slice(0, 200) ?? null, prRefs, issueRefs, r.status);
        if (role === "worker") mapped++;
      }
    }
  }
  db.exec("COMMIT");
  log(`[orca] ${rows.length} dispatches, ${mapped} worker dispatch->session links`);
  orch.close(); sess.close();
}
