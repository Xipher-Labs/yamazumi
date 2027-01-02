// agentsview (https://github.com/kenn-io/agentsview, MIT) as the per-machine collector.
// It indexes 50+ coding agents into a local SQLite archive. Yamazumi reads that archive
// read-only and keeps only usage metadata: no message text, tool output or file content.
//
// Mapping:
// - messages.token_usage → llm_calls (one row per model response; Claude request id kept
//                          as the OpenTelemetry dedupe key)
// - usage_events  → llm_calls only for sessions whose agent records session-level totals
// - sessions      → cwd, git branch, parent session, PR links (session_pr_evidence)
//
// Optional location index replaces session guesses on covered responses only.
import { DatabaseSync } from "node:sqlite";
import { prMentionRegexes } from "../util.ts";

const TOOL: Record<string, string> = { claude: "claude-code" };

function stripAgentPrefix(id: string, agent: string): string {
  return id.startsWith(`${agent}:`) ? id.slice(agent.length + 1) : id;
}

export function collectAgentsview(db: DatabaseSync, archive: string, repo: string, log = console.error, locationFile?: string) {
  const av = new DatabaseSync(archive, { readOnly: true });
  av.exec("PRAGMA query_only=1; PRAGMA busy_timeout=30000;");

  const locations = locationFile ? new DatabaseSync(locationFile, { readOnly: true }) : null;
  try {
    const lookup = locations?.prepare(`SELECT coalesce(l.worktree_root,l.cwd) AS folder
      FROM usage_locations u JOIN session_locations l USING(session_id,start_ordinal)
      WHERE u.session_id=? AND u.message_id=?`);
    // Forked transcripts can repeat a response in several sessions. Yamazumi
    // deduplicates globally by response ID, so conflicting folders must never
    // depend on the order in which the archive returns those sessions.
    const ambiguous = new Set<string>();
    if (locations) {
      const conflicts = locations.prepare(`SELECT message_id FROM usage_locations
        JOIN session_locations USING(session_id,start_ordinal)
        WHERE message_id NOT LIKE 'ordinal:%'
        GROUP BY message_id HAVING count(DISTINCT coalesce(worktree_root,cwd,'')) > 1`);
      for (const r of conflicts.iterate()) ambiguous.add(String(r.message_id));
    }
    collectArchive(db, av, repo, log, ambiguous, lookup);
  } finally {
    locations?.close();
    av.close();
  }
}

function collectArchive(db: DatabaseSync, av: DatabaseSync, repo: string, log: typeof console.error,
  ambiguous: Set<string>, lookup?: ReturnType<DatabaseSync["prepare"]>) {
  const sessions = av.prepare(`
    SELECT id, agent, machine, cwd, start_cwd, git_branch, parent_session_id, relationship_type,
           structured_pr_links, entrypoint, session_kind, is_automated
    FROM sessions WHERE deleted_at IS NULL`).all() as any[];

  const upSession = db.prepare(`INSERT OR REPLACE INTO sessions
    (tool, session_id, parent_session_id, originator, start_cwd, start_branch, source_file)
    VALUES (?,?,?,?,?,?,?)`);
  const upEvidence = db.prepare(`INSERT INTO session_pr_evidence(tool,session_id,repo,pr_number,kind,hits)
    VALUES (?,?,?,?,'pr-link',1) ON CONFLICT DO NOTHING`);
  const ctx = new Map<string, { tool: string; sid: string; agentId: string | null; cwd: string | null; branch: string | null; parent: string | null }>();

  db.exec("BEGIN");
  for (const s of sessions) {
    const tool = TOOL[s.agent] ?? s.agent;
    const sid = stripAgentPrefix(s.id, s.agent);
    const cwd = s.cwd || s.start_cwd || null;
    const branch = s.git_branch || null;
    const parent = s.parent_session_id ? stripAgentPrefix(s.parent_session_id, s.agent) : null;
    // Claude sub-agents fold into the session that launched them (framework unit rule), as
    // Yamazumi's own parser does; other agents keep child sessions separate.
    const fold = tool === "claude-code" && s.relationship_type === "subagent" && parent;
    ctx.set(s.id, { tool, sid: fold ? parent! : sid, agentId: fold ? sid : null, cwd, branch, parent });
    if (fold) continue;
    upSession.run(tool, sid, parent, s.relationship_type || s.session_kind || s.entrypoint || null, cwd, branch, `agentsview:${s.machine}`);
    let links: any[] = [];
    try { links = s.structured_pr_links ? JSON.parse(s.structured_pr_links) : []; } catch { /* malformed */ }
    for (const l of links) {
      if (l?.repository === repo && Number.isFinite(Number(l.number))) upEvidence.run(tool, sid, repo, Number(l.number));
    }
  }
  db.exec("COMMIT");

  // PR mentions in the session's own commands and outputs (gh pr <verb> N, pull URLs, --pr N),
  // the same evidence Yamazumi's parsers extract. Content is scanned locally; only the PR
  // number and a hit count are stored.
  const mentionRes = prMentionRegexes(repo);
  const mentions = new Map<string, number>();
  const scan = (sessionId: string, text: string | null) => {
    const c = ctx.get(sessionId);
    if (!c || !text) return;
    for (const re of mentionRes) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        const k = `${c.tool}\u0000${c.sid}\u0000${m[1]}`;
        mentions.set(k, (mentions.get(k) ?? 0) + 1);
      }
    }
  };
  const hint = "(x LIKE '%pull/%' OR x LIKE '%gh pr %' OR x LIKE '%--pr%')";
  for (const r of av.prepare(`SELECT session_id, input_json AS a, result_content AS b FROM tool_calls
      WHERE ${hint.replaceAll("x", "input_json")} OR ${hint.replaceAll("x", "result_content")}`).iterate() as Iterable<any>) {
    scan(r.session_id, r.a); scan(r.session_id, r.b);
  }
  for (const r of av.prepare(`SELECT session_id, content AS a FROM messages WHERE ${hint.replaceAll("x", "content")}`).iterate() as Iterable<any>) {
    scan(r.session_id, r.a);
  }
  const upMention = db.prepare(`INSERT INTO session_pr_evidence(tool,session_id,repo,pr_number,kind,hits)
    VALUES (?,?,?,?,'mention',?) ON CONFLICT DO UPDATE SET hits = excluded.hits`);
  db.exec("BEGIN");
  for (const [k, hits] of mentions) {
    const [tool, sid, pr] = k.split("\u0000");
    upMention.run(tool, sid, repo, Number(pr), hits);
  }
  db.exec("COMMIT");

  // Per-response usage lives in messages.token_usage (JSON, provider-shaped); usage_events
  // holds session-level totals for agents that only record those.
  const rows = av.prepare(`
    SELECT m.session_id, m.ordinal, m.timestamp, m.model, m.claude_request_id, m.claude_message_id,
           m.is_sidechain, m.token_usage
    FROM messages m WHERE m.token_usage <> ''`).iterate() as Iterable<any>;
  const sessionTotals = av.prepare(`
    SELECT u.id, u.session_id, u.model, u.input_tokens, u.output_tokens, u.cache_creation_input_tokens,
           u.cache_read_input_tokens, u.reasoning_tokens, u.cost_microdollars, u.dedup_key, u.occurred_at
    FROM usage_events u
    WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.session_id = u.session_id AND m.token_usage <> '')`).all() as any[];

  const ins = db.prepare(`INSERT INTO llm_calls
    (tool,call_id,session_id,agent_id,ts,model,cwd,branch,input_tokens,cache_read_tokens,cache_write_tokens,
     output_tokens,reasoning_tokens,raw_lines,source,request_id,cost_usd)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,'agentsview',?,?)
    ON CONFLICT(tool,call_id) DO UPDATE SET
      input_tokens=max(input_tokens,excluded.input_tokens), cache_read_tokens=max(cache_read_tokens,excluded.cache_read_tokens),
      cache_write_tokens=max(cache_write_tokens,excluded.cache_write_tokens), output_tokens=max(output_tokens,excluded.output_tokens),
      reasoning_tokens=max(reasoning_tokens,excluded.reasoning_tokens), raw_lines=raw_lines+1,
      cwd=excluded.cwd, branch=excluded.branch`);
  // A transcript row from agentsview supersedes the OpenTelemetry row of the same request.
  const dropOtel = db.prepare("DELETE FROM llm_calls WHERE tool = ? AND source = 'otel' AND request_id = ?");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

  let n = 0, matched = 0, unknown = 0;
  db.exec("BEGIN");
  for (const r of rows) {
    const c = ctx.get(r.session_id);
    if (!c || !r.timestamp || r.model === "<synthetic>") continue;
    let u: any;
    try { u = JSON.parse(r.token_usage); } catch { continue; }
    // Both providers report reasoning inside output_tokens; the breakdown is kept separately.
    const reasoning = num(u.reasoning_tokens) || num(u.output_tokens_details?.thinking_tokens);
    const req = r.claude_request_id || null;
    // Claude message ids match Yamazumi's own parser keys, so both collectors stay comparable.
    const callId = r.claude_message_id || `av:${r.session_id}:${r.ordinal}`;
    const location = c.tool === "claude-code"
      ? ambiguous.has(callId) ? { folder: null } : lookup?.get(r.session_id, r.claude_message_id || "ordinal:" + r.ordinal)
      : undefined;
    // A recorded branch can remain stale across worktrees. Never pair it with
    // a corrected folder, or replace explicit unknown with the session cwd.
    if (location) {
      matched++;
      if (location.folder == null) unknown++;
    }
    ins.run(c.tool, callId, c.sid, c.agentId, r.timestamp, r.model || null,
      location ? location.folder : c.cwd, location ? null : c.branch,
      num(u.input_tokens), num(u.cache_read_input_tokens), num(u.cache_creation_input_tokens),
      num(u.output_tokens), reasoning, req, null);
    if (req) dropOtel.run(c.tool, req);
    if (++n % 50000 === 0) { db.exec("COMMIT"); db.exec("BEGIN"); log(`[agentsview] ${n} calls`); }
  }
  for (const r of sessionTotals) {
    const c = ctx.get(r.session_id);
    const ts = r.occurred_at;
    if (!c || !ts) continue;
    ins.run(c.tool, `av:u:${r.dedup_key || r.id}`, c.sid, null, ts, r.model, c.cwd, c.branch,
      r.input_tokens, r.cache_read_input_tokens, r.cache_creation_input_tokens, r.output_tokens,
      r.reasoning_tokens, null, r.cost_microdollars == null ? null : r.cost_microdollars / 1e6);
    n++;
  }
  db.exec("COMMIT");
  if (lookup) log(`[agentsview] indexed response rows: ${matched}, unknown folders: ${unknown}`);
  log(`[agentsview] ${sessions.length} sessions, ${n} calls, ${mentions.size} session→PR mentions`);
}
