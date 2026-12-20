// agentsview (https://github.com/kenn-io/agentsview, MIT) as the per-machine collector.
// It indexes 50+ coding agents into a local SQLite archive. Yamazumi reads that archive
// read-only and keeps only usage metadata: no message text, tool output or file content.
//
// Mapping:
// - usage_events  → llm_calls (one row per priced model response, deduped by agentsview)
// - messages      → timestamp and Claude request id of that response (OTel dedupe key)
// - sessions      → cwd, git branch, parent session, PR links (session_pr_evidence)
//
// Branch and cwd are per session in agentsview (per call in Yamazumi's own parsers), so
// attribution rule 1 uses the session branch.
import { DatabaseSync } from "node:sqlite";

const TOOL: Record<string, string> = { claude: "claude-code" };

function stripAgentPrefix(id: string, agent: string): string {
  return id.startsWith(`${agent}:`) ? id.slice(agent.length + 1) : id;
}

export function collectAgentsview(db: DatabaseSync, archive: string, repo: string, log = console.error) {
  const av = new DatabaseSync(archive, { readOnly: true });
  av.exec("PRAGMA query_only=1; PRAGMA busy_timeout=30000;");

  const sessions = av.prepare(`
    SELECT id, agent, machine, cwd, start_cwd, git_branch, parent_session_id, relationship_type,
           structured_pr_links, entrypoint, session_kind, is_automated
    FROM sessions WHERE deleted_at IS NULL`).all() as any[];

  const upSession = db.prepare(`INSERT OR REPLACE INTO sessions
    (tool, session_id, parent_session_id, originator, start_cwd, start_branch, source_file)
    VALUES (?,?,?,?,?,?,?)`);
  const upEvidence = db.prepare(`INSERT INTO session_pr_evidence(tool,session_id,repo,pr_number,kind,hits)
    VALUES (?,?,?,?,'pr-link',1) ON CONFLICT DO NOTHING`);
  const ctx = new Map<string, { tool: string; sid: string; cwd: string | null; branch: string | null; parent: string | null }>();

  db.exec("BEGIN");
  for (const s of sessions) {
    const tool = TOOL[s.agent] ?? s.agent;
    const sid = stripAgentPrefix(s.id, s.agent);
    const cwd = s.cwd || s.start_cwd || null;
    const branch = s.git_branch || null;
    const parent = s.parent_session_id ? stripAgentPrefix(s.parent_session_id, s.agent) : null;
    ctx.set(s.id, { tool, sid, cwd, branch, parent });
    upSession.run(tool, sid, parent, s.relationship_type || s.session_kind || s.entrypoint || null, cwd, branch, `agentsview:${s.machine}`);
    let links: any[] = [];
    try { links = s.structured_pr_links ? JSON.parse(s.structured_pr_links) : []; } catch { /* malformed */ }
    for (const l of links) {
      if (l?.repository === repo && Number.isFinite(Number(l.number))) upEvidence.run(tool, sid, repo, Number(l.number));
    }
  }
  db.exec("COMMIT");

  const rows = av.prepare(`
    SELECT u.id, u.session_id, u.model, u.input_tokens, u.output_tokens, u.cache_creation_input_tokens,
           u.cache_read_input_tokens, u.reasoning_tokens, u.cost_microdollars, u.dedup_key, u.occurred_at,
           m.timestamp AS msg_ts, m.claude_request_id, m.claude_message_id, m.is_sidechain
    FROM usage_events u
    LEFT JOIN messages m ON m.session_id = u.session_id AND m.ordinal = u.message_ordinal`).iterate() as Iterable<any>;

  const ins = db.prepare(`INSERT INTO llm_calls
    (tool,call_id,session_id,agent_id,ts,model,cwd,branch,input_tokens,cache_read_tokens,cache_write_tokens,
     output_tokens,reasoning_tokens,raw_lines,source,request_id,cost_usd)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,'agentsview',?,?)
    ON CONFLICT(tool,call_id) DO UPDATE SET
      input_tokens=excluded.input_tokens, cache_read_tokens=excluded.cache_read_tokens,
      cache_write_tokens=excluded.cache_write_tokens, output_tokens=excluded.output_tokens,
      reasoning_tokens=excluded.reasoning_tokens, cost_usd=excluded.cost_usd,
      cwd=excluded.cwd, branch=excluded.branch`);
  // A transcript row from agentsview supersedes the OpenTelemetry row of the same request.
  const dropOtel = db.prepare("DELETE FROM llm_calls WHERE tool = ? AND source = 'otel' AND request_id = ?");

  let n = 0;
  db.exec("BEGIN");
  for (const r of rows) {
    const c = ctx.get(r.session_id);
    if (!c) continue;
    const ts = r.occurred_at || r.msg_ts;
    if (!ts) continue;
    const req = r.claude_request_id || null;
    // Claude message ids match Yamazumi's own parser keys, so both collectors stay comparable.
    const callId = r.claude_message_id || `av:${r.dedup_key || r.id}`;
    ins.run(c.tool, callId, c.sid, r.is_sidechain ? "sidechain" : null, ts, r.model, c.cwd, c.branch,
      r.input_tokens, r.cache_read_input_tokens, r.cache_creation_input_tokens, r.output_tokens,
      r.reasoning_tokens, req, r.cost_microdollars == null ? null : r.cost_microdollars / 1e6);
    if (req) dropOtel.run(c.tool, req);
    if (++n % 50000 === 0) { db.exec("COMMIT"); db.exec("BEGIN"); log(`[agentsview] ${n} calls`); }
  }
  db.exec("COMMIT");
  av.close();
  log(`[agentsview] ${sessions.length} sessions, ${n} calls`);
}
