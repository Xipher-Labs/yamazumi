// Attribution checks. Invariants must always hold: a failure is a bug in Yamazumi and makes
// `yamazumi check` exit non-zero. Anomalies are patterns that have hidden misattribution before
// (orchestrators charging the PR whose worktree they stood in, sessions from another project
// charging PRs by number, marathon sessions); each one lists the PRs to inspect with `explain`.
import type { DatabaseSync } from "node:sqlite";
import { loadPricer } from "./pricing.ts";

export type Finding = { check: string; kind: "invariant" | "anomaly"; ok: boolean; detail: string; prs?: number[] };

const DIRECT = "('1-branch','2-orca-dispatch','3-worktree','4-session')";

export function runChecks(db: DatabaseSync, repo: string, pricesPath: string): Finding[] {
  const one = (sql: string, ...p: any[]) => db.prepare(sql).get(...p) as any;
  const all = (sql: string, ...p: any[]) => db.prepare(sql).all(...p) as any[];
  const out: Finding[] = [];
  const name = repo.split("/")[1].toLowerCase();

  // ---- invariants
  const calls = one("SELECT count(*) n FROM llm_calls").n, attributed = one("SELECT count(*) n, count(DISTINCT tool || '|' || call_id) d FROM call_attr");
  out.push({ check: "every call has exactly one attribution", kind: "invariant", ok: calls === attributed.n && attributed.n === attributed.d,
    detail: `${calls} calls, ${attributed.n} attribution rows, ${attributed.d} distinct` });

  const badShares = all(`SELECT tool, session_id, sum(share) s FROM coord_alloc GROUP BY 1, 2 HAVING abs(sum(share) - 1) > 1e-6`);
  out.push({ check: "coordination shares of each session sum to 1", kind: "invariant", ok: !badShares.length, detail: `${badShares.length} sessions off` });

  const outside = all(`SELECT DISTINCT a.pr_number n FROM call_attr a JOIN llm_calls c USING(tool, call_id) JOIN prs p ON p.repo=? AND p.number=a.pr_number
    WHERE a.rule IN ('1-branch','3-worktree') AND (julianday(c.ts) < julianday(p.created_at) - 7 OR (p.closed_at IS NOT NULL AND julianday(c.ts) > julianday(p.closed_at) + 1.0/24))`, repo).map((r) => r.n);
  out.push({ check: "branch and worktree charges fall inside the PR's window", kind: "invariant", ok: !outside.length, detail: `${outside.length} PRs with charges outside [created - 7 d, closed + 1 h]`, prs: outside });

  const offScope = all(`SELECT DISTINCT a.pr_number n FROM call_attr a JOIN llm_calls c USING(tool, call_id)
    WHERE a.rule IN ${DIRECT} AND a.pr_number IS NOT NULL AND (c.tool, c.session_id) NOT IN (SELECT tool, session_id FROM session_scope)`).map((r) => r.n);
  out.push({ check: "only sessions that worked in the repo charge its PRs", kind: "invariant", ok: !offScope.length, detail: `${offScope.length} PRs charged by sessions outside the repo`, prs: offScope });

  const orch = all(`SELECT DISTINCT a.pr_number n FROM call_attr a JOIN llm_calls c USING(tool, call_id) JOIN session_class sc ON sc.tool=c.tool AND sc.session_id=c.session_id
    WHERE sc.cls='orchestrator' AND a.rule IN ('1-branch','3-worktree','4-session')`).map((r) => r.n);
  out.push({ check: "orchestrator sessions never charge a PR directly", kind: "invariant", ok: !orch.length, detail: `${orch.length} PRs`, prs: orch });

  const afterClose = all(`SELECT DISTINCT a.pr_number n FROM call_attr a JOIN call_after_close x USING(tool, call_id) WHERE a.pr_number = x.closed_pr`).map((r) => r.n);
  out.push({ check: "work after a PR closed is never charged to it", kind: "invariant", ok: !afterClose.length, detail: `${afterClose.length} PRs`, prs: afterClose });

  // ---- anomalies (inspect, not necessarily wrong)
  const bouncing = all(`SELECT a.pr_number n, c.session_id s, sw.switches, sw.branches, count(*) k FROM call_attr a JOIN llm_calls c USING(tool, call_id)
    JOIN session_switches sw ON sw.tool=c.tool AND sw.session_id=c.session_id
    WHERE a.rule IN ${DIRECT} AND sw.switches >= 5 * sw.branches AND sw.branches >= 3 GROUP BY 1, 2 HAVING k >= 200`);
  out.push({ check: "sessions that bounce between branches and still charge a PR directly", kind: "anomaly", ok: !bouncing.length,
    detail: `${bouncing.length} PR-session pairs (switches ≥ 5 × branches, ≥ 200 calls)`, prs: [...new Set(bouncing.map((r) => r.n))] });

  const marathon = all(`SELECT a.pr_number n, c.session_id s, count(*) k, (julianday(max(c.ts)) - julianday(min(c.ts))) * 24 h,
      (julianday(coalesce(p.closed_at, max(c.ts))) - julianday(p.created_at)) * 24 open_h
    FROM call_attr a JOIN llm_calls c USING(tool, call_id) JOIN prs p ON p.repo=? AND p.number=a.pr_number
    WHERE a.rule IN ${DIRECT} GROUP BY 1, 2 HAVING k >= 1000 AND h > 3 * open_h + 48`, repo);
  out.push({ check: "marathon sessions: active far longer than the PR they charge", kind: "anomaly", ok: !marathon.length,
    detail: `${marathon.length} PR-session pairs (≥ 1,000 calls, span > 3 × PR open time + 48 h)`, prs: [...new Set(marathon.map((r) => r.n))] });

  // cost outliers by tier: > 10 × the tier's median and > USD 100
  const price = loadPricer(pricesPath);
  const cost = new Map<number, number>();
  for (const r of all(`SELECT a.pr_number n, c.model, sum(c.input_tokens) input_tokens, sum(c.cache_read_tokens) cache_read_tokens,
      sum(c.cache_write_tokens) cache_write_tokens, sum(c.output_tokens) output_tokens FROM call_attr a JOIN llm_calls c USING(tool, call_id)
      WHERE a.rule IN ${DIRECT} AND a.pr_number IS NOT NULL GROUP BY 1, 2`)) cost.set(r.n, (cost.get(r.n) ?? 0) + (price(r) ?? 0));
  const tier = new Map(all("SELECT number, coalesce(review_tier, '-') t FROM prs WHERE repo=?", repo).map((r) => [r.number, r.t]));
  // promotion PRs move changes already counted; their release work is real but not a change's cost
  for (const r of all(`SELECT number FROM prs WHERE repo=? AND (coalesce(head_ref, '') LIKE 'release/%' OR coalesce(head_ref, '') IN (SELECT DISTINCT base_ref FROM prs WHERE repo=? AND base_ref IS NOT NULL))`, repo, repo)) cost.delete(r.number);
  const byTier = new Map<string, number[]>();
  for (const [n, c] of cost) (byTier.get(tier.get(n) ?? "-") ?? byTier.set(tier.get(n) ?? "-", []).get(tier.get(n) ?? "-")!).push(c);
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1] ?? 0; };
  const outliers = [...cost].filter(([n, c]) => c > 100 && c > 10 * median(byTier.get(tier.get(n) ?? "-") ?? [])).sort((a, b) => b[1] - a[1]).map(([n]) => n);
  out.push({ check: "direct cost far above the PR's tier (> 10 × tier median and > USD 100)", kind: "anomaly", ok: !outliers.length,
    detail: `${outliers.length} PRs`, prs: outliers });

  // Charged PRs whose only link to the repo is a branch name: a same-named branch in another repo would look identical.
  const branchOnly = all(`SELECT DISTINCT a.pr_number n FROM call_attr a JOIN llm_calls c USING(tool, call_id)
    LEFT JOIN sessions s ON s.tool=c.tool AND s.session_id=c.session_id
    WHERE a.rule IN ('1-branch','3-worktree') AND lower(coalesce(c.cwd, s.start_cwd, '')) NOT LIKE ? AND lower(coalesce(s.repo_url, '')) NOT LIKE ?`, `%${name}%`, `%${repo.toLowerCase()}%`).map((r) => r.n);
  out.push({ check: "PRs charged by sessions linked to the repo only through a branch name", kind: "anomaly", ok: !branchOnly.length, detail: `${branchOnly.length} PRs`, prs: branchOnly });
  return out;
}

export function checksMarkdown(findings: Finding[]): string {
  const icon = (f: Finding) => (f.ok ? "ok" : f.kind === "invariant" ? "FAIL" : "review");
  return ["| Result | Kind | Check | Detail | PRs to inspect |", "|---|---|---|---|---|",
    ...findings.map((f) => `| ${icon(f)} | ${f.kind} | ${f.check} | ${f.detail} | ${(f.prs ?? []).slice(0, 12).map((n) => "#" + n).join(" ")}${(f.prs?.length ?? 0) > 12 ? " …" : ""} |`)].join("\n");
}
