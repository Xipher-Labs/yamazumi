// `yamazumi demo`: builds a synthetic ledger for a fictional company (Another Boring Company,
// repository another-boring-company/checkout) so
// anyone can try every command, the MCP server and the PDF report without real data.
// Deterministic (seeded), so the same command always produces the same numbers. One week has a
// CI incident: a flaky end-to-end test fails runs, ejects PRs from the merge queue and makes
// agents spend extra sessions chasing it, so reports have a real-looking cause to find.
import type { DatabaseSync } from "node:sqlite";
import { attribute } from "./attribute.ts";

export const DEMO_REPO = "another-boring-company/checkout";

function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const normal = () => Math.sqrt(-2 * Math.log(next() || 1e-9)) * Math.cos(2 * Math.PI * next());
  return { next, pick: <T>(xs: T[]) => xs[Math.floor(next() * xs.length)], logn: (mu: number, sigma: number) => Math.exp(mu + sigma * normal()) };
}

const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");

export function buildDemo(db: DatabaseSync, opts: { weeks?: number; end?: string; seed?: number } = {}) {
  const r = rng(opts.seed ?? 7);
  const weeks = opts.weeks ?? 8;
  const end = Date.parse((opts.end ?? new Date().toISOString().slice(0, 10)) + "T00:00:00Z");
  const start = end - weeks * 7 * 864e5;
  const AREAS = ["payments", "catalog", "search", "accounts", "platform", "growth"];
  for (const t of ["prs", "llm_calls", "sessions", "session_pr_evidence", "pr_events", "ci_runs", "ci_jobs", "ci_days", "pr_session_trailers"]) db.exec(`DELETE FROM ${t} WHERE 1`);

  const pr = db.prepare(`INSERT INTO prs (repo,number,title,state,is_draft,author,head_ref,base_ref,created_at,merged_at,closed_at,additions,deletions,changed_files,commits,codex_rounds,reviews,comments,labels,review_tier,executor,primary_issue)
    VALUES (?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,1,0,?,?,?,NULL)`);
  const call = db.prepare(`INSERT INTO llm_calls (tool,call_id,session_id,ts,model,cwd,branch,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,reasoning_tokens,source) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,'log')`);
  const sess = db.prepare("INSERT OR IGNORE INTO sessions (tool, session_id, start_cwd, start_branch) VALUES (?,?,?,?)");
  const ev = db.prepare("INSERT OR IGNORE INTO session_pr_evidence (tool, session_id, repo, pr_number, kind, hits) VALUES (?,?,?,?,?,?)");
  const pe = db.prepare("INSERT OR IGNORE INTO pr_events (repo, number, kind, at, detail) VALUES (?,?,?,?,?)");
  const run = db.prepare("INSERT INTO ci_runs (repo,run_id,attempt,workflow,event,head_branch,head_sha,pr_number,status,conclusion,created_at,started_at,updated_at,jobs_sampled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const job = db.prepare("INSERT INTO ci_jobs (repo,job_id,run_id,attempt,name,conclusion,created_at,started_at,completed_at,runner_name,runner_group,hosted,labels) VALUES (?,?,?,1,?,?,?,?,?,'runner-1','Default',0,'[\"self-hosted\"]')");

  let n = 100, callId = 0, runId = 1, jobId = 1;
  const burst = (tool: string, sid: string, t0: number, k: number, model: string, cwd: string, branch: string | null, ctx: number) => {
    for (let i = 0; i < k; i++) {
      const t = t0 + i * (0.4 + r.next() * 1.2) * 60e3;
      if (t >= end) break; // nothing after the demo's end date
      call.run(tool, `c${++callId}`, sid, iso(t), model, cwd, branch, Math.round(r.logn(7, 0.6)), Math.round(ctx * (0.6 + r.next() * 0.8)), Math.round(r.logn(9, 1)), Math.round(r.logn(6.3, 0.8)));
    }
  };
  db.exec("BEGIN");
  const orchestrator = "orch-campaign";
  sess.run("claude-code", orchestrator, "/work/checkout", "main");
  const prNumbers: number[] = [];
  for (let w = 0; w < weeks; w++) {
    const perWeek = Math.round(18 + w * 4 + r.next() * 6);
    const incident = w === weeks - 3; // the flaky-test week
    for (let i = 0; i < perWeek; i++) {
      const num = ++n, area = r.pick(AREAS);
      const tier = area === "payments" || area === "accounts" ? (r.next() < 0.7 ? "S" : "N") : r.next() < 0.1 ? "D" : r.next() < 0.2 ? "S" : "N";
      const lines = Math.round(r.logn(tier === "S" ? 6 : 5, 1.1));
      const created = start + (w * 7 + r.next() * 7) * 864e5;
      const hoursOpen = r.logn(tier === "S" ? 3.2 : 2.3, 0.8) * (incident ? 2.2 : 1);
      const u = r.next(), fate = created + hoursOpen * 36e5 > end ? "open" : u < 0.05 ? "closed" : "merged";
      const closedAt = fate === "open" ? null : created + hoursOpen * 36e5;
      const executor = r.next() < 0.65 ? "Claude" : "Codex";
      const branch = `${r.pick(["feature", "fix", "chore"])}/${area}-${num}`;
      const rounds = Math.min(12, Math.round(r.logn(tier === "S" ? 1.2 : 0.4, 0.6)));
      pr.run(DEMO_REPO, num, `${r.pick(["Add", "Fix", "Refactor", "Harden", "Speed up"])} ${area} ${r.pick(["flow", "API", "job", "validation", "cache", "UI"])}`, fate === "merged" ? "MERGED" : fate === "closed" ? "CLOSED" : "OPEN",
        "agent-bot", branch, "main", iso(created), fate === "merged" ? iso(closedAt!) : null, closedAt ? iso(closedAt) : null,
        Math.round(lines * 0.7), Math.round(lines * 0.3), Math.max(1, Math.round(lines / 60)), Math.max(1, Math.round(lines / 80)), rounds,
        `P${tier === "S" ? r.pick([0, 1, 1]) : r.pick([1, 2, 2, 3])},area:${area}`, tier, executor);
      prNumbers.push(num);
      // worker sessions on the branch, sized by change size and tier
      const workers = 1 + (r.next() < 0.3 ? 1 : 0) + rounds + (incident && r.next() < 0.6 ? 2 : 0); // + sessions chasing the flaky test
      for (let s = 0; s < workers; s++) {
        const tool = s === 0 ? (executor === "Claude" ? "claude-code" : "codex") : "codex";
        const sid = `${tool}-${num}-${s}`, cwd = `/work/checkout-worktrees/${num}`;
        sess.run(tool, sid, cwd, branch);
        const chasing = incident && s >= workers - 2 && workers > 2; // sessions re-running and debugging the flaky test
        const k = Math.round(Math.min(900, r.logn(3.4, 0.7) * Math.sqrt(lines / 40) * (tier === "S" ? 1.6 : 1) * (chasing ? 2.5 : 1)));
        burst(tool, sid, created - 1800e3 + s * 3 * 36e5, Math.max(5, k), tool === "codex" ? "gpt-6.2-sol" : r.pick(["claude-opus-5-5", "claude-sonnet-5-5"]), cwd, branch, r.logn(11.4, 0.4));
        if (s === 0 && fate !== "open" && r.next() < 0.15) burst(tool, sid, closedAt! + 3 * 36e5, 20, "claude-sonnet-5-5", cwd, branch, 80_000); // after close
      }
      ev.run("claude-code", orchestrator, DEMO_REPO, num, "pr-link", 1 + Math.round(r.next() * (tier === "S" ? 4 : 1)));
      // merge queue and CI
      if (fate === "merged") {
        const entries = 1 + (r.next() < (incident ? 0.7 : 0.25) ? 1 : 0) + (r.next() < (incident ? 0.35 : 0.06) ? 2 : 0);
        for (let e = 0; e < entries; e++) {
          const at = closedAt! - (entries - e) * 50 * 60e3;
          pe.run(DEMO_REPO, num, "AddedToMergeQueueEvent", iso(at), null);
          pe.run(DEMO_REPO, num, "RemovedFromMergeQueueEvent", iso(at + 40 * 60e3), e === entries - 1 ? "MERGED" : incident ? r.pick(["FAILED_CHECKS", "FAILED_CHECKS", "CHECKS_TIMED_OUT"]) : r.pick(["MANUAL", "FAILED_CHECKS", "MANUAL", "MERGE_CONFLICT"]));
        }
      }
      const runs = 2 + Math.round(r.logn(1, 0.6)) + (incident ? 4 : 0);
      for (let k = 0; k < runs; k++) {
        const t = created + (k + 1) * 30 * 60e3, concl = r.next() < 0.12 ? "cancelled" : r.next() < (incident ? 0.45 : 0.08) ? "failure" : "success", id = runId++;
        const flaky = incident && concl === "failure";
        run.run(DEMO_REPO, id, flaky ? 2 : 1, flaky ? "E2E" : r.pick(["CI", "CI", "E2E"]), k === runs - 1 && fate === "merged" ? "merge_group" : "pull_request", branch, `sha${id}`, num, "completed", concl, iso(t), iso(t + 6e4), iso(t + 20 * 60e3), 1);
        for (let j = 0; j < 3; j++) job.run(DEMO_REPO, jobId++, id, flaky && j === 2 ? "e2e-checkout-payment" : `job-${j}`, flaky && j < 2 ? "success" : concl, iso(t), iso(t + (0.5 + r.logn(0, 1)) * 60e3), iso(t + (8 + r.next() * 12) * 60e3));
      }
    }
  }
  // the orchestrator: long-running, in the main checkout, bouncing through worktrees
  for (let d = 0; d < weeks * 7; d += 1) burst("claude-code", orchestrator, start + d * 864e5 + 9 * 36e5, 60, "claude-opus-5-5", "/work/checkout", "main", 150_000);
  // exploration with no branch
  sess.run("codex", "explore-1", "/work/checkout", "main");
  burst("codex", "explore-1", start + 5 * 864e5, 120, "gpt-6.2-sol", "/work/checkout", null, 90_000);
  // one reverted change
  const victim = prNumbers[Math.floor(prNumbers.length / 2)];
  const vt = db.prepare("SELECT merged_at FROM prs WHERE number=?").get(victim) as any;
  if (vt?.merged_at) pr.run(DEMO_REPO, ++n, `Revert "change" (#${victim})`, "MERGED", "agent-bot", `revert/${victim}`, "main", vt.merged_at, iso(Date.parse(vt.merged_at) + 36e5), iso(Date.parse(vt.merged_at) + 36e5), 40, 40, 2, 1, 0, "P1,area:platform", "N", "Claude");
  db.exec("COMMIT");
  attribute(db, DEMO_REPO);
  return { repo: DEMO_REPO, prs: n - 100, calls: callId, runs: runId - 1 };
}
