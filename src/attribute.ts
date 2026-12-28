// Attribution ladder (docs/ATTRIBUTION.md): branch -> worktree -> session link -> coordination -> unattributed.
import type { DatabaseSync } from "node:sqlite";

export const ATTRIBUTION_VERSION = 1;

const BASES = "('main','master','staging','HEAD','')";

export function attribute(db: DatabaseSync, repo: string, opts: { coordinatorMinPrs?: number; orchestratorMinPrs?: number } = {}) {
  // Prefer explicit GitHub identity to weak branch evidence. Keep unknown remotes unresolved.
  db.exec("DROP TABLE IF EXISTS temp.foreign_sessions; CREATE TEMP TABLE foreign_sessions(tool TEXT, session_id TEXT, PRIMARY KEY(tool,session_id))");
  const block = db.prepare("INSERT INTO foreign_sessions VALUES (?,?)");
  for (const s of db.prepare("SELECT tool,session_id,repo_url FROM sessions WHERE repo_url IS NOT NULL").iterate()) {
    const remote = String(s.repo_url).trim().replace(/\/+$/, "").replace(/\.git$/i, "");
    const name = remote.match(/^(?:(?:https?:\/\/|ssh:\/\/)?(?:[^/]+@)?github\.com[:/])?([\w.-]+\/[\w.-]+)$/i)?.[1];
    if (name && name.toLowerCase() !== repo.toLowerCase()) block.run(s.tool, s.session_id);
  }
  const minPrs = opts.coordinatorMinPrs ?? 4;
  // A session with evidence on this many PRs runs a campaign (dispatch, merges, polling). When it
  // stands in a PR's worktree it is still orchestrating, so branch evidence does not charge it.
  const orchestratorPrs = opts.orchestratorMinPrs ?? 30;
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

  -- branch -> PR (same repo, call within [created-7d, closed+1h]); earliest qualifying PR.
  -- The hour after closing covers housekeeping (status sync, handoff). Later work on the same
  -- branch did not go into that change: it is flagged after-close below, never charged to it.
  DROP TABLE IF EXISTS pr_window;
  CREATE TABLE pr_window AS
    SELECT number, head_ref, julianday(created_at) - 7 AS j0,
      coalesce(julianday(closed_at) + 1.0 / 24, 1e9) AS j1, julianday(closed_at) AS jc, created_at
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
    SELECT b.tool, b.call_id, CASE WHEN f.tool IS NULL THEN r.number END AS pr_rec, CASE WHEN f.tool IS NULL THEN wt.number END AS pr_wt
    FROM call_branch b
    LEFT JOIN foreign_sessions f ON f.tool=b.tool AND f.session_id=b.session_id
    LEFT JOIN r ON r.tool = b.tool AND r.call_id = b.call_id AND r.rn = 1
    LEFT JOIN wt ON wt.tool = b.tool AND wt.call_id = b.call_id AND wt.rn = 1;
  CREATE INDEX ix_cpb ON call_pr_branch(tool, call_id);

  -- calls on the branch of a PR that had already closed, with no newer PR on that branch
  DROP TABLE IF EXISTS call_after_close;
  CREATE TABLE call_after_close AS
    SELECT b.tool, b.call_id, min(w.number) AS closed_pr
    FROM call_branch b JOIN call_pr_branch pb USING(tool, call_id)
    JOIN pr_window w ON w.head_ref IN (b.rec_branch, b.wt_branch) AND w.jc IS NOT NULL AND julianday(b.ts) > w.j1
    WHERE pb.pr_rec IS NULL AND pb.pr_wt IS NULL
    GROUP BY 1, 2;
  CREATE INDEX ix_cac ON call_after_close(tool, call_id);

  -- Sessions in this repository's scope: they ran in a directory named after the repo, worked on
  -- one of its PR branches, are named by a commit trailer, or were dispatched for it. Evidence from any other session (a PR
  -- number mentioned while working on another project) never charges this repo's PRs.
  DROP TABLE IF EXISTS session_scope;
  CREATE TABLE session_scope AS
    SELECT DISTINCT c.tool, c.session_id FROM llm_calls c
    LEFT JOIN call_pr_branch pb USING(tool, call_id)
    WHERE lower(coalesce(c.cwd, '')) LIKE '%${repo.split("/")[1].toLowerCase()}%' OR coalesce(pb.pr_rec, pb.pr_wt) IS NOT NULL
    UNION
    SELECT DISTINCT tool, session_id FROM sessions WHERE lower(coalesce(start_cwd, '')) LIKE '%${repo.split("/")[1].toLowerCase()}%'
      OR lower(coalesce(repo_url, '')) LIKE '%${repo.toLowerCase()}%'
    UNION
    -- a commit trailer in this repo names the session explicitly
    SELECT DISTINCT s.tool, s.session_id FROM pr_session_trailers t JOIN sessions s ON s.session_id = t.session_id AND (t.tool IS NULL OR t.tool = s.tool)
    WHERE t.repo = '${repo}';
  CREATE INDEX ix_scope ON session_scope(tool, session_id);

  -- Branch switching: orchestrators bounce between PR worktrees; serial workers move once per branch.
  DROP TABLE IF EXISTS session_switches;
  CREATE TABLE session_switches AS
    WITH b AS (SELECT tool, session_id, ts, coalesce(rec_branch, wt_branch) br FROM call_branch WHERE coalesce(rec_branch, wt_branch) IS NOT NULL),
    s AS (SELECT tool, session_id, br, lag(br) OVER (PARTITION BY tool, session_id ORDER BY ts) prev FROM b)
    SELECT tool, session_id, count(DISTINCT br) branches, sum(br <> prev) switches FROM s GROUP BY 1, 2;
  CREATE INDEX ix_sw ON session_switches(tool, session_id);

  -- session evidence: distinct PRs per session (links + mentions + branches it worked on)
  DROP TABLE IF EXISTS session_prs;
  CREATE TABLE session_prs AS
    SELECT tool, session_id, pr_number, sum(w) AS weight FROM (
      SELECT tool, session_id, pr_number, 10*hits AS w FROM session_pr_evidence WHERE repo='${repo}' AND kind='pr-link'
      UNION ALL
      SELECT tool, session_id, pr_number, hits FROM session_pr_evidence WHERE repo='${repo}' AND kind='mention'
      UNION ALL
      -- the session ran in a checkout named after the PR (rv-4473-r1): as strong as a PR link
      SELECT tool, session_id, pr_number, 10 FROM session_pr_evidence WHERE repo='${repo}' AND kind='cwd-pr'
      UNION ALL
      -- a commit trailer names the session that wrote the change: the strongest session evidence
      SELECT DISTINCT s.tool, s.session_id, t.number, 50
      FROM pr_session_trailers t JOIN sessions s ON s.session_id = t.session_id AND (t.tool IS NULL OR t.tool = s.tool)
      WHERE t.repo='${repo}'
      UNION ALL
      SELECT c.tool, c.session_id, coalesce(pb.pr_rec, pb.pr_wt), 5
      FROM llm_calls c JOIN call_pr_branch pb USING(tool, call_id)
      WHERE coalesce(pb.pr_rec, pb.pr_wt) IS NOT NULL
      GROUP BY 1,2,3
    ) WHERE pr_number IN (SELECT number FROM prs WHERE repo='${repo}')
      AND (tool, session_id) IN (SELECT tool, session_id FROM session_scope)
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
      CASE WHEN (n_prs >= ${orchestratorPrs} AND 1.0 * weight / tot < 0.5)
             OR (SELECT sw.switches >= 20 * sw.branches AND sw.branches >= 3 FROM session_switches sw
                 WHERE sw.tool = ranked.tool AND sw.session_id = ranked.session_id) THEN 'orchestrator'
           WHEN n_prs < ${minPrs} OR 1.0 * weight / tot >= 0.5 THEN 'focused' ELSE 'coordinator' END AS cls
    FROM ranked WHERE rn = 1;

  -- Orchestrator evidence (optional; see collectors/orca.ts)
  CREATE TABLE IF NOT EXISTS orca_dispatch (dispatch_id TEXT, run_id TEXT, task_id TEXT, role TEXT, tool TEXT,
    session_id TEXT, j0 REAL, j1 REAL, worktree TEXT, title TEXT, pr_refs TEXT, issue_refs TEXT, status TEXT);

  -- dispatch -> PR: explicit PR reference first, else the PR whose Primary issue matches
  DROP TABLE IF EXISTS dispatch_pr;
  CREATE TABLE dispatch_pr AS
    WITH d AS (SELECT DISTINCT dispatch_id, j0, pr_refs, issue_refs FROM orca_dispatch WHERE role = 'worker'),
    explicit AS (
      SELECT d.dispatch_id, CAST(je.value AS INTEGER) AS pr,
        row_number() OVER (PARTITION BY d.dispatch_id ORDER BY je.key) rn
      FROM d, json_each(d.pr_refs) je
      JOIN prs p ON p.repo = '${repo}' AND p.number = CAST(je.value AS INTEGER)),
    via_issue AS (
      SELECT d.dispatch_id, p.number AS pr,
        row_number() OVER (PARTITION BY d.dispatch_id ORDER BY je.key, abs(julianday(p.created_at) - d.j0)) rn
      FROM d, json_each(d.issue_refs) je
      JOIN prs p ON p.repo = '${repo}'
        AND p.primary_issue = CASE WHEN je.value GLOB '[0-9]*' AND je.value NOT GLOB '*[^0-9]*' THEN '#' || je.value ELSE je.value END
        AND julianday(p.created_at) BETWEEN d.j0 - 7 AND d.j0 + 7)
    SELECT d.dispatch_id, coalesce(e.pr, i.pr) AS pr, CASE WHEN e.pr IS NOT NULL THEN 'pr-ref' ELSE 'issue-ref' END AS via
    FROM d
    LEFT JOIN explicit e ON e.dispatch_id = d.dispatch_id AND e.rn = 1
    LEFT JOIN via_issue i ON i.dispatch_id = d.dispatch_id AND i.rn = 1
    WHERE coalesce(e.pr, i.pr) IS NOT NULL;

  -- call -> dispatch: worker session and call inside the dispatch window (latest start wins)
  DROP TABLE IF EXISTS call_dispatch;
  CREATE TABLE call_dispatch AS
    WITH m AS (
      SELECT c.tool, c.call_id, dp.pr,
        row_number() OVER (PARTITION BY c.tool, c.call_id ORDER BY o.j0 DESC) rn
      FROM llm_calls c
      JOIN orca_dispatch o ON o.role = 'worker' AND o.tool = c.tool AND o.session_id = c.session_id
        AND julianday(c.ts) BETWEEN o.j0 AND o.j1 + 0.02
      JOIN dispatch_pr dp ON dp.dispatch_id = o.dispatch_id)
    SELECT tool, call_id, pr FROM m WHERE rn = 1;
  CREATE INDEX ix_cd ON call_dispatch(tool, call_id);

  -- A dispatch names the PR, but work after that PR closed (+1 h) still did not go into it.
  INSERT INTO call_after_close
    SELECT cd.tool, cd.call_id, cd.pr FROM call_dispatch cd JOIN llm_calls c USING(tool, call_id)
    JOIN prs p ON p.repo = '${repo}' AND p.number = cd.pr
    WHERE p.closed_at IS NOT NULL AND julianday(c.ts) > julianday(p.closed_at) + 1.0 / 24
      AND (cd.tool, cd.call_id) NOT IN (SELECT tool, call_id FROM call_after_close);
  DELETE FROM call_dispatch WHERE (tool, call_id) IN (SELECT tool, call_id FROM call_after_close);
  -- Sessions Orca dispatched for this repo are in its scope.
  INSERT INTO session_scope SELECT DISTINCT tool, session_id FROM orca_dispatch WHERE role = 'worker'
    AND (tool, session_id) NOT IN (SELECT tool, session_id FROM session_scope);

  -- sessions Orca knows only as coordinators (never as workers)
  DROP TABLE IF EXISTS orca_coordinators;
  CREATE TABLE orca_coordinators AS
    SELECT DISTINCT tool, session_id FROM orca_dispatch WHERE role = 'coordinator'
    EXCEPT SELECT DISTINCT tool, session_id FROM orca_dispatch WHERE role = 'worker';

  DROP TABLE IF EXISTS call_attr;
  CREATE TABLE call_attr AS
    SELECT c.tool, c.call_id,
      CASE
        WHEN f.tool IS NOT NULL THEN NULL
        WHEN cd.pr IS NULL AND sc.cls = 'orchestrator' THEN NULL
        WHEN pb.pr_rec IS NOT NULL THEN pb.pr_rec
        WHEN cd.pr IS NOT NULL THEN cd.pr
        WHEN pb.pr_wt IS NOT NULL THEN pb.pr_wt
        WHEN oc.session_id IS NOT NULL OR sc.cls IN ('coordinator', 'orchestrator') THEN NULL
        WHEN ac.call_id IS NOT NULL THEN NULL
        WHEN sc.cls = 'focused' THEN sc.top_pr
      END AS pr_number,
      CASE
        WHEN f.tool IS NOT NULL THEN '6-unattributed'
        WHEN cd.pr IS NULL AND sc.cls = 'orchestrator' THEN '5-coordination'
        WHEN pb.pr_rec IS NOT NULL THEN '1-branch'
        WHEN cd.pr IS NOT NULL THEN '2-orca-dispatch'
        WHEN pb.pr_wt IS NOT NULL THEN '3-worktree'
        WHEN oc.session_id IS NOT NULL OR sc.cls IN ('coordinator', 'orchestrator') THEN '5-coordination'
        WHEN ac.call_id IS NOT NULL THEN '6-unattributed'
        WHEN sc.cls = 'focused' THEN '4-session'
        ELSE '6-unattributed'
      END AS rule,
      CASE WHEN f.tool IS NOT NULL THEN 'foreign-repo' WHEN pb.pr_rec IS NULL AND cd.pr IS NULL AND pb.pr_wt IS NULL AND oc.session_id IS NULL AND coalesce(sc.cls, '') NOT IN ('coordinator', 'orchestrator')
        AND ac.call_id IS NOT NULL THEN 'after-close' END AS note
    FROM llm_calls c
    JOIN call_pr_branch pb USING(tool, call_id)
    LEFT JOIN foreign_sessions f ON f.tool=c.tool AND f.session_id=c.session_id
    LEFT JOIN call_after_close ac ON ac.tool = c.tool AND ac.call_id = c.call_id
    LEFT JOIN call_dispatch cd ON cd.tool = c.tool AND cd.call_id = c.call_id
    LEFT JOIN orca_coordinators oc ON oc.tool = c.tool AND oc.session_id = c.session_id
    LEFT JOIN session_class sc ON sc.tool = c.tool AND sc.session_id = c.session_id;
  CREATE INDEX ix_attr ON call_attr(tool, call_id);
  CREATE INDEX ix_attr_pr ON call_attr(pr_number);

  -- Coordination allocation (activity-based): each coordination session's spend is split
  -- across the pull requests that session itself named (pr-link x10, mentions by hits).
  -- Rule 6 spend stays unallocated and is reported as pure overhead.
  DROP TABLE IF EXISTS coord_alloc;
  CREATE TABLE coord_alloc AS
    WITH ev AS (
      SELECT e.tool, e.session_id, e.pr_number,
             sum(CASE WHEN e.kind = 'pr-link' THEN 10 * e.hits ELSE e.hits END) AS w
      FROM session_pr_evidence e
      JOIN prs p ON p.repo = e.repo AND p.number = e.pr_number
      WHERE e.repo = '${repo}'
        AND (e.tool, e.session_id) IN (SELECT DISTINCT c.tool, c.session_id FROM llm_calls c
                                        JOIN call_attr a USING(tool, call_id) WHERE a.rule = '5-coordination')
      GROUP BY 1, 2, 3
    )
    SELECT tool, session_id, pr_number, w * 1.0 / sum(w) OVER (PARTITION BY tool, session_id) AS share FROM ev;
  CREATE INDEX ix_coord ON coord_alloc(tool, session_id);
  CREATE INDEX ix_coord_pr ON coord_alloc(pr_number);
  `);
}
