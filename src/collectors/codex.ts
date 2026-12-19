// Codex CLI rollouts: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
//
// Measurement notes:
// - token_count events carry a cumulative total_token_usage; a call's usage is the
//   delta between consecutive totals. Repeated events with an unchanged total
//   (rate-limit refreshes) contribute zero.
// - The first event uses last_token_usage instead of the total, so a forked rollout
//   that starts from its parent's cumulative total is not double counted.
// - Codex input_tokens INCLUDES cached tokens; we store uncached input separately
//   (input - cached) so the columns are comparable with Claude's.
// - Rollouts rarely record a branch (git.branch is usually absent); attribution uses
//   cwd -> branch learned from other tools, then PR mentions in the session.
import type { DatabaseSync } from "node:sqlite";
import { fileUnchanged, markFile } from "../db.ts";
import { n, prMentionRegexes, readLines, statOrNull, walkJsonl } from "../util.ts";

export async function collectCodex(db: DatabaseSync, roots: string[], repo: string, log = console.error, sel: { k: number; n: number; since: number } = { k: 0, n: 1, since: 0 }) {
  const files = roots.flatMap((r) => walkJsonl(r)).filter((_, i) => i % sel.n === sel.k);
  log(`[codex] ${files.length} rollout files`);
  const ins = db.prepare(`INSERT OR REPLACE INTO llm_calls
    (tool,call_id,session_id,agent_id,ts,model,cwd,branch,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,raw_lines)
    VALUES ('codex',?,?,NULL,?,?,?,?,?,?,0,?,?,1)`);
  const upSession = db.prepare(`INSERT OR REPLACE INTO sessions(tool,session_id,parent_session_id,originator,repo_url,start_cwd,start_branch,start_commit,source_file)
    VALUES ('codex',?,?,?,?,?,?,?,?)`);
  const upEvidence = db.prepare(`INSERT INTO session_pr_evidence(tool,session_id,repo,pr_number,kind,hits)
    VALUES ('codex',?,?,?,'mention',?) ON CONFLICT DO UPDATE SET hits=max(hits,excluded.hits)`);
  const mentionRes = prMentionRegexes(repo);
  let done = 0, skipped = 0;
  for (const file of files) {
    const st = statOrNull(file);
    if (!st || st.mtimeMs < sel.since) continue;
    if (fileUnchanged(db, file, st.size, st.mtimeMs)) { skipped++; continue; }
    let sid: string | null = null, cwd: string | null = null, model: string | null = null, branch: string | null = null;
    let prevTotal: any = null, ordinal = 0;
    const rows: any[][] = [];
    const mentions = new Map<string, number>();
    let meta: any = null;
    for await (const line of readLines(file)) {
      if (!line) continue;
      if (line.includes("pull/") || line.includes("gh pr ") || line.includes("--pr")) {
        for (const re of mentionRes) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(line))) mentions.set(m[1], (mentions.get(m[1]) ?? 0) + 1);
        }
      }
      const isMeta = line.includes('"type":"session_meta"');
      const isTurn = line.includes('"type":"turn_context"');
      const isTok = line.includes('"token_count"') && line.includes('"total_token_usage"');
      if (!isMeta && !isTurn && !isTok) continue;
      let o: any;
      try { o = JSON.parse(line); } catch { continue; }
      const p = o.payload ?? {};
      if (o.type === "session_meta" && !meta) {
        meta = p; sid = p.id ?? p.session_id; cwd = p.cwd ?? null; branch = p.git?.branch ?? null;
      } else if (o.type === "turn_context") {
        cwd = p.cwd ?? cwd; model = p.model ?? model;
      } else if (p.type === "token_count" && p.info?.total_token_usage) {
        const t = p.info.total_token_usage;
        let d: any;
        if (!prevTotal) d = p.info.last_token_usage ?? t;
        else d = {
          input_tokens: n(t.input_tokens) - n(prevTotal.input_tokens),
          cached_input_tokens: n(t.cached_input_tokens) - n(prevTotal.cached_input_tokens),
          output_tokens: n(t.output_tokens) - n(prevTotal.output_tokens),
          reasoning_output_tokens: n(t.reasoning_output_tokens) - n(prevTotal.reasoning_output_tokens),
        };
        prevTotal = t;
        const inp = n(d.input_tokens), cached = n(d.cached_input_tokens);
        if (inp <= 0 && n(d.output_tokens) <= 0) continue;
        rows.push([`${sid}:${ordinal++}`, sid, o.timestamp, model, cwd, branch,
          Math.max(0, inp - cached), Math.max(0, cached), Math.max(0, n(d.output_tokens)), Math.max(0, n(d.reasoning_output_tokens))]);
      }
    }
    if (!sid) { markFile(db, file, st.size, st.mtimeMs); continue; }
    db.exec("BEGIN");
    for (const r of rows) ins.run(...r);
    upSession.run(sid, meta?.parent_thread_id ?? meta?.forked_from_id ?? null, meta?.originator ?? null,
      meta?.git?.repository_url ?? null, meta?.cwd ?? null, meta?.git?.branch ?? null, meta?.git?.commit_hash ?? null, file);
    for (const [pr, hits] of mentions) upEvidence.run(sid, repo, Number(pr), hits);
    markFile(db, file, st.size, st.mtimeMs);
    db.exec("COMMIT");
    if (++done % 500 === 0) log(`[codex] ${done}/${files.length - skipped}`);
  }
  log(`[codex] ingested ${done}, unchanged ${skipped}`);
}
