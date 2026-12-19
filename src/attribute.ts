// Attribution ladder (docs/ATTRIBUTION.md): branch -> worktree -> session link -> coordination -> unattributed.
import type { DatabaseSync } from "node:sqlite";

const BASES = "('main','master','staging','HEAD','')";

export function attribute(db: DatabaseSync, repo: string, opts: { coordinatorMinPrs?: number } = {}) {
  const minPrs = opts.coordinatorMinPrs ?? 4;
  db.exec(`
  CREATE INDEX IF NOT EXISTS ix_calls_cwd ON llm_calls(cwd, ts);
  CREATE INDEX IF NOT EXISTS ix_calls_session ON llm_calls(tool, session_id);
  CREATE INDEX IF NOT EXISTS ix_prs_head ON prs(repo, head_ref);

  -- worktree (cwd) -> branch intervals, learned from every call that recorded a branch
  DROP TABLE IF EXISTS cwd_branch;
  CREATE TABLE cwd_branch AS
    SELECT cwd, branch, min(ts) AS t0, max(ts) AS t1
    FROM llm_calls
    WHERE cwd IS NOT NULL AND branch IS NOT NULL AND branch NOT IN ${BASES}
    GROUP BY cwd, branch;
  CREATE INDEX ix_cb ON cwd_branch(cwd);

  -- effective branch per call: recorded, else worktree interval (+-6h), nearest first
  DROP TABLE IF EXISTS call_branch;
  CREATE TABLE call_branch AS
    WITH cand AS (
      SELECT c.tool, c.call_id, c.session_id, c.ts, c.branch, cb.branch AS wb,
        row_number() OVER (PARTITION BY c.tool, c.call_id
          ORDER BY abs(julianday(c.ts) - julianday(cb.t0))) AS rn
      FROM llm_calls c
      LEFT JOIN cwd_branch cb ON cb.cwd = c.cwd
        AND julianday(c.ts) BETWEEN julianday(cb.t0) - 0.25 AND julianday(cb.t1) + 0.25)
    SELECT tool, call_id, session_id, ts,
      CASE WHEN branch IS NOT NULL AND branch NOT IN ${BASES} THEN branch END AS rec_branch,
      wb AS wt_branch
    FROM cand WHERE rn = 1;

  -- branch -> PR (same repo, call within [created-7d, closed+24h]); earliest qualifying PR
  DROP TABLE IF EXISTS pr_window;
  CREATE TABLE pr_window AS
    SELECT number, head_ref, julianday(created_at) - 7 AS j0,
      coalesce(julianday(closed_at) + 1, 1e9) AS j1, created_at
    FROM prs WHERE repo = '${repo}';
  CREATE INDEX ix_prw ON pr_window(head_ref);

  DROP TABLE IF EXISTS call_pr_branch;
  CREATE TABLE call_pr_branch AS
    WITH r AS (
      SELECT b.tool, b.call_id, w.number,
        row_number() OVER (PARTITION BY b.tool, b.call_id ORDER BY w.created_at) rn
      FROM call_branch b JOIN pr_window w ON w.head_ref = b.rec_branch
        AND julianday(b.ts) BETWEEN w.j0 AND w.j1),
    wt AS (
      SELECT b.tool, b.call_id, w.number,
        row_number() OVER (PARTITION BY b.tool, b.call_id ORDER BY w.created_at) rn
      FROM call_branch b JOIN pr_window w ON w.head_ref = b.wt_branch
        AND julianday(b.ts) BETWEEN w.j0 AND w.j1)
    SELECT b.tool, b.call_id, r.number AS pr_rec, wt.number AS pr_wt
    FROM call_branch b
    LEFT JOIN r ON r.tool = b.tool AND r.call_id = b.call_id AND r.rn = 1
    LEFT JOIN wt ON wt.tool = b.tool AND wt.call_id = b.call_id AND wt.rn = 1;
  CREATE INDEX ix_cpb ON call_pr_branch(tool, call_id);

  -- session evidence: distinct PRs per session (links + mentions + branches it worked on)
  DROP TABLE IF EXISTS session_prs;
  CREATE TABLE session_prs AS
    SELECT tool, session_id, pr_number, sum(w) AS weight FROM (
      SELECT tool, session_id, pr_number, 10*hits AS w FROM session_pr_evidence WHERE repo='${repo}' AND kind='pr-link'
      UNION ALL
      SELECT tool, session_id, pr_number, hits FROM session_pr_evidence WHERE repo='${repo}' AND kind='mention'
      UNION ALL
      SELECT c.tool, c.session_id, coalesce(pb.pr_rec, pb.pr_wt), 5
      FROM llm_calls c JOIN call_pr_branch pb USING(tool, call_id)
      WHERE coalesce(pb.pr_rec, pb.pr_wt) IS NOT NULL
      GROUP BY 1,2,3
    ) WHERE pr_number IN (SELECT number FROM prs WHERE repo='${repo}')
    GROUP BY 1,2,3;

  -- focused = one PR holds >= 50% of the session's evidence weight (or < minPrs PRs);
  -- otherwise the session coordinates many changes and its calls are overhead.
  DROP TABLE IF EXISTS session_class;
  CREATE TABLE session_class AS
    WITH ranked AS (
      SELECT tool, session_id, pr_number, weight,
        row_number() OVER (PARTITION BY tool, session_id ORDER BY weight DESC) rn,
        sum(weight) OVER (PARTITION BY tool, session_id) tot,
        count(*) OVER (PARTITION BY tool, session_id) n_prs
      FROM session_prs)
    SELECT tool, session_id, n_prs, pr_number AS top_pr, 1.0 * weight / tot AS top_share,
      CASE WHEN n_prs < ${minPrs} OR 1.0 * weight / tot >= 0.5 THEN 'focused' ELSE 'coordinator' END AS cls
    FROM ranked WHERE rn = 1;

  DROP TABLE IF EXISTS call_attr;
  CREATE TABLE call_attr AS
    SELECT c.tool, c.call_id,
      CASE
        WHEN pb.pr_rec IS NOT NULL THEN pb.pr_rec
        WHEN pb.pr_wt IS NOT NULL THEN pb.pr_wt
        WHEN sc.cls = 'focused' THEN sc.top_pr
      END AS pr_number,
      CASE
        WHEN pb.pr_rec IS NOT NULL THEN '1-branch'
        WHEN pb.pr_wt IS NOT NULL THEN '2-worktree'
        WHEN sc.cls = 'focused' THEN '3-session'
        WHEN sc.cls = 'coordinator' THEN '4-coordination'
        ELSE '5-unattributed'
      END AS rule
    FROM llm_calls c
    JOIN call_pr_branch pb USING(tool, call_id)
    LEFT JOIN session_class sc ON sc.tool = c.tool AND sc.session_id = c.session_id;
  CREATE INDEX ix_attr ON call_attr(tool, call_id);
  `);
}
