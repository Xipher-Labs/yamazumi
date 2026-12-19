// Claude Code transcripts: <config>/projects/<project>/<session>.jsonl and
// <session>/subagents/agent-<id>.jsonl.
//
// Measurement notes (see docs/ATTRIBUTION.md):
// - One API response can be written as several transcript lines (one per content
//   block), each repeating the same usage. We dedupe by message.id and keep the max
//   of each counter, so a response is counted once.
// - Forked/resumed sessions can copy earlier messages into a new file; the global
//   (tool, message.id) key keeps them counted once.
// - gitBranch and cwd are recorded per line, which makes per-turn attribution possible.
import type { DatabaseSync } from "node:sqlite";
import { fileUnchanged, markFile } from "../db.ts";
import { n, prMentionRegexes, readLines, statOrNull, walkJsonl } from "../util.ts";

type Call = {
  id: string; session: string; agent: string | null; ts: string; model: string | null;
  cwd: string | null; branch: string | null; req: string | null;
  inp: number; cr: number; cw: number; out: number; reas: number; lines: number;
};

export async function collectClaude(db: DatabaseSync, roots: string[], repo: string, log = console.error, sel: { k: number; n: number; since: number } = { k: 0, n: 1, since: 0 }) {
  const files = roots.flatMap((r) => walkJsonl(r)).filter((_, i) => i % sel.n === sel.k);
  log(`[claude] ${files.length} transcript files`);
  const upsert = db.prepare(`INSERT INTO llm_calls
    (tool,call_id,session_id,agent_id,ts,model,cwd,branch,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,raw_lines,request_id)
    VALUES ('claude-code',?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(tool,call_id) DO UPDATE SET
      input_tokens=max(input_tokens,excluded.input_tokens),
      cache_read_tokens=max(cache_read_tokens,excluded.cache_read_tokens),
      cache_write_tokens=max(cache_write_tokens,excluded.cache_write_tokens),
      output_tokens=max(output_tokens,excluded.output_tokens),
      reasoning_tokens=max(reasoning_tokens,excluded.reasoning_tokens),
      raw_lines=max(raw_lines,excluded.raw_lines),
      request_id=coalesce(request_id,excluded.request_id)`);
  // A transcript row carries cwd/branch, so it replaces the OpenTelemetry row of the same request.
  const dropOtel = db.prepare("DELETE FROM llm_calls WHERE tool='claude-code' AND source='otel' AND request_id=?");
  const upSession = db.prepare(`INSERT OR IGNORE INTO sessions(tool,session_id,parent_session_id,originator,start_cwd,start_branch,source_file)
    VALUES ('claude-code',?,?,?,?,?,?)`);
  const upEvidence = db.prepare(`INSERT INTO session_pr_evidence(tool,session_id,repo,pr_number,kind,hits)
    VALUES ('claude-code',?,?,?,?,?) ON CONFLICT DO UPDATE SET hits=max(hits,excluded.hits)`);
  const mentionRes = prMentionRegexes(repo);

  let done = 0, skipped = 0;
  for (const file of files) {
    const st = statOrNull(file);
    if (!st || st.mtimeMs < sel.since) continue;
    if (fileUnchanged(db, file, st.size, st.mtimeMs)) { skipped++; continue; }
    const calls = new Map<string, Call>();
    const links = new Map<string, number>();
    const mentions = new Map<string, number>();
    let sessionId: string | null = null, firstCwd: string | null = null, firstBranch: string | null = null;
    const isSub = file.includes("/subagents/");
    for await (const line of readLines(file)) {
      if (line.includes('"type":"pr-link"')) {
        try {
          const o = JSON.parse(line);
          if (o.prRepository === repo && o.prNumber) {
            const k = `${o.sessionId}|${o.prNumber}`;
            links.set(k, (links.get(k) ?? 0) + 1);
          }
        } catch { /* ignore */ }
        continue;
      }
      // Mentions of PRs in tool calls / outputs (reviewers, coordinators).
      if (line.includes("pull/") || line.includes("gh pr ") || line.includes("--pr")) {
        for (const re of mentionRes) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(line))) mentions.set(m[1], (mentions.get(m[1]) ?? 0) + 1);
        }
      }
      if (!line.includes('"type":"assistant"') || !line.includes('"usage"')) continue;
      let o: any;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.type !== "assistant" || !o.message?.usage) continue;
      const u = o.message.usage;
      const id = o.message.id ?? o.requestId ?? o.uuid;
      if (!id) continue;
      sessionId ??= o.sessionId;
      firstCwd ??= o.cwd ?? null;
      if (!firstBranch && o.gitBranch && o.gitBranch !== "HEAD") firstBranch = o.gitBranch;
      const cur = calls.get(id);
      const c: Call = {
        id, session: o.sessionId, agent: isSub ? (o.agentId ?? null) : null, ts: o.timestamp,
        model: o.message.model ?? null, cwd: o.cwd ?? null, branch: o.gitBranch ?? null, req: o.requestId ?? null,
        inp: n(u.input_tokens), cr: n(u.cache_read_input_tokens), cw: n(u.cache_creation_input_tokens),
        out: n(u.output_tokens), reas: n(u.output_tokens_details?.thinking_tokens), lines: 1,
      };
      if (cur) {
        cur.inp = Math.max(cur.inp, c.inp); cur.cr = Math.max(cur.cr, c.cr); cur.cw = Math.max(cur.cw, c.cw);
        cur.out = Math.max(cur.out, c.out); cur.reas = Math.max(cur.reas, c.reas); cur.lines++;
      } else calls.set(id, c);
    }
    db.exec("BEGIN");
    for (const c of calls.values()) {
      if (c.model === "<synthetic>") continue;
      upsert.run(c.id, c.session, c.agent, c.ts, c.model, c.cwd, c.branch, c.inp, c.cr, c.cw, c.out, c.reas, c.lines, c.req);
      if (c.req) dropOtel.run(c.req);
    }
    if (sessionId) {
      upSession.run(sessionId, null, isSub ? "subagent-file" : "main", firstCwd, firstBranch, file);
      for (const [k, hits] of links) {
        const [sid, pr] = k.split("|");
        upEvidence.run(sid, repo, Number(pr), "pr-link", hits);
      }
      for (const [pr, hits] of mentions) upEvidence.run(sessionId, repo, Number(pr), "mention", hits);
    }
    markFile(db, file, st.size, st.mtimeMs);
    db.exec("COMMIT");
    if (++done % 500 === 0) log(`[claude] ${done}/${files.length - skipped}`);
  }
  log(`[claude] ingested ${done}, unchanged ${skipped}`);
}
