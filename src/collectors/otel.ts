// OpenTelemetry events written by the local collector (deploy/otel-collector.yaml) as
// OTLP/JSON lines: <dir>/logs.jsonl plus rotated backups (logs-<timestamp>.jsonl).
//
// One row per model response:
// - Claude Code `api_request`: tokens, cost_usd, request_id, query_source. Includes calls
//   that never reach a transcript (session titles, compaction, classifiers).
// - Codex `codex.sse_event` with event.kind = response.completed. input_token_count
//   includes cached input, so uncached input = input - cached (same rule as rollouts).
//
// Dedupe against the transcript collectors, which carry cwd/branch per call:
// - Claude: same request_id → the transcript row wins (see collectors/claude.ts).
// - Codex: a session with rollout rows keeps them; its otel rows are dropped.
// Identity attributes (email, account ids) are never stored.
import type { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileUnchanged, markFile } from "../db.ts";
import { readLines, statOrNull } from "../util.ts";

type Attrs = Record<string, unknown>;

function attrs(list: { key: string; value: Record<string, unknown> }[] | undefined): Attrs {
  const out: Attrs = {};
  for (const a of list ?? []) out[a.key] = Object.values(a.value ?? {})[0];
  return out;
}

const s = (v: unknown) => (v == null ? null : String(v));
// OTLP/JSON encodes int64 values as strings.
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

export async function collectOtel(db: DatabaseSync, dir: string, log = console.error) {
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => /^logs.*\.jsonl$/.test(f)).map((f) => join(dir, f));
  } catch {
    log(`[otel] no collector output at ${dir}`);
    return;
  }
  const ins = db.prepare(`INSERT INTO llm_calls
    (tool,call_id,session_id,agent_id,ts,model,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,raw_lines,source,request_id,cost_usd,query_source)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,1,'otel',?,?,?)
    ON CONFLICT(tool,call_id) DO NOTHING`);
  const hasLog = db.prepare("SELECT 1 FROM llm_calls WHERE tool='claude-code' AND source <> 'otel' AND request_id=? LIMIT 1");
  let calls = 0, skippedDup = 0;
  for (const file of files) {
    const st = statOrNull(file);
    if (!st) continue;
    // The active file grows; rotated backups are immutable and skipped once read.
    if (fileUnchanged(db, file, st.size, st.mtimeMs)) continue;
    db.exec("BEGIN");
    for await (const line of readLines(file)) {
      let o: any;
      try { o = JSON.parse(line); } catch { continue; }
      for (const r of o.resourceLogs ?? []) {
        const service = s(attrs(r.resource?.attributes)["service.name"]);
        for (const sc of r.scopeLogs ?? []) for (const rec of sc.logRecords ?? []) {
          const a = attrs(rec.attributes);
          const ev = a["event.name"];
          const ts = s(a["event.timestamp"]) ?? new Date(Number(BigInt(rec.timeUnixNano ?? 0) / 1000000n)).toISOString();
          if (ev === "api_request" && service === "claude-code") {
            const req = s(a.request_id);
            if (!req || !a["session.id"]) continue;
            if (hasLog.get(req)) { skippedDup++; continue; }
            calls += Number(ins.run("claude-code", `otel:${req}`, s(a["session.id"]), s(a.agent_id), ts, s(a.model),
              n(a.input_tokens), n(a.cache_read_tokens), n(a.cache_creation_tokens), n(a.output_tokens), 0,
              req, a.cost_usd == null ? null : Number(a.cost_usd), s(a.query_source)).changes);
          } else if (ev === "codex.sse_event" && a["event.kind"] === "response.completed" && a.input_token_count != null) {
            const conv = s(a["conversation.id"]);
            if (!conv) continue;
            const inp = n(a.input_token_count), cached = n(a.cached_token_count);
            calls += Number(ins.run("codex", `otel:${conv}:${ts}`, conv, null, ts, s(a.model),
              Math.max(0, inp - cached), cached, n(a.cache_write_token_count), n(a.output_token_count),
              n(a.reasoning_token_count), null, null, s(a.originator)).changes);
          }
        }
      }
    }
    markFile(db, file, st.size, st.mtimeMs);
    db.exec("COMMIT");
  }
  const drop = db.prepare(`DELETE FROM llm_calls WHERE tool='codex' AND source='otel'
    AND session_id IN (SELECT DISTINCT session_id FROM llm_calls WHERE tool='codex' AND source <> 'otel')`).run();
  log(`[otel] ${files.length} files, ${calls} new calls, ${skippedDup} already in transcripts, ${drop.changes} codex rows superseded by rollouts`);
}
