-- Yamazumi views over DevLake's domain layer + the yz_ tables written by `yamazumi export:devlake`.
-- Direct = attribution rules 1-4 (docs/ATTRIBUTION.md); overhead = rules 5-6.
-- reasoning_tokens is a breakdown of output_tokens (Anthropic and OpenAI both include it), never add them.

-- One row per pull request: delivery facts from DevLake, direct agent cost from Yamazumi.
CREATE OR REPLACE VIEW yz_pr AS
SELECT r.name AS repo, pr.pull_request_key AS number, pr.id AS pr_id, pr.title, pr.status,
       pr.base_ref, pr.head_ref, pr.created_date, pr.merged_date, pr.closed_date,
       pr.additions, pr.deletions,
       m.review_tier, m.executor, m.codex_rounds,
       TIMESTAMPDIFF(MINUTE, pr.created_date, pr.merged_date) / 60.0 AS open_to_merge_h,
       coalesce(c.calls, 0) AS calls,
       coalesce(c.output_tokens, 0) AS output_tokens,
       coalesce(c.api_cost_usd, 0) AS direct_cost_usd,
       coalesce(c.claude_output, 0) AS claude_output_tokens,
       coalesce(c.codex_output, 0) AS codex_output_tokens,
       coalesce(k.coordination_cost_usd, 0) AS coordination_cost_usd,
       coalesce(c.api_cost_usd, 0) + coalesce(k.coordination_cost_usd, 0) AS loaded_cost_usd
FROM pull_requests pr
JOIN repos r ON r.id = pr.base_repo_id
LEFT JOIN yz_pr_meta m ON m.repo = r.name AND m.number = pr.pull_request_key
LEFT JOIN (
  SELECT repo, pr_number, count(*) AS calls, sum(output_tokens) AS output_tokens,
         sum(api_cost_usd) AS api_cost_usd,
         sum(CASE WHEN tool = 'claude-code' THEN output_tokens END) AS claude_output,
         sum(CASE WHEN tool = 'codex' THEN output_tokens END) AS codex_output
  FROM yz_calls WHERE rule NOT IN ('5-coordination', '6-unattributed') GROUP BY repo, pr_number
) c ON c.repo = r.name AND c.pr_number = pr.pull_request_key
LEFT JOIN (
  -- coordination sessions split across the PRs they named (see coord_alloc in src/attribute.ts)
  SELECT a.repo, a.pr_number, sum(s.cost * a.share) AS coordination_cost_usd
  FROM yz_coord_alloc a
  JOIN (SELECT tool, session_id, sum(api_cost_usd) AS cost FROM yz_calls WHERE rule = '5-coordination' GROUP BY 1, 2) s
    ON s.tool = a.tool AND s.session_id = a.session_id
  GROUP BY 1, 2
) k ON k.repo = r.name AND k.pr_number = pr.pull_request_key;

-- Weekly ledger: where in-scope spend went, and the overhead multiplier (total / direct).
CREATE OR REPLACE VIEW yz_week_spend AS
SELECT DATE_SUB(DATE(ts), INTERVAL WEEKDAY(ts) DAY) AS week,
       sum(api_cost_usd) AS total_cost_usd,
       sum(CASE WHEN rule IN ('1-branch','2-orca-dispatch','3-worktree','4-session') THEN api_cost_usd END) AS direct_cost_usd,
       sum(CASE WHEN rule = '5-coordination' THEN api_cost_usd END) AS coordination_cost_usd,
       sum(CASE WHEN rule = '6-unattributed' OR rule IS NULL THEN api_cost_usd END) AS unattributed_cost_usd,
       sum(output_tokens) AS output_tokens,
       sum(CASE WHEN source = 'otel' AND query_source NOT IN ('sdk', 'repl_main_thread') THEN api_cost_usd END) AS agent_internal_cost_usd
FROM yz_calls WHERE in_scope = 1 GROUP BY week;

-- Weekly Yamazumi scorecard: spend, outcomes and the composite metrics.
CREATE OR REPLACE VIEW yz_week AS
SELECT s.week, s.total_cost_usd, s.direct_cost_usd, s.coordination_cost_usd, s.unattributed_cost_usd,
       s.total_cost_usd / nullif(s.direct_cost_usd, 0) AS overhead_multiplier,
       o.merged_prs, o.closed_unmerged_prs,
       s.total_cost_usd / nullif(o.merged_prs, 0) AS cost_per_merged_pr_usd,
       o.cost_on_merged / nullif(o.cost_on_closed + o.cost_on_merged, 0) AS cost_yield
FROM yz_week_spend s
LEFT JOIN (
  SELECT DATE_SUB(DATE(coalesce(merged_date, closed_date)), INTERVAL WEEKDAY(coalesce(merged_date, closed_date)) DAY) AS week,
         sum(merged_date IS NOT NULL) AS merged_prs,
         sum(merged_date IS NULL AND closed_date IS NOT NULL) AS closed_unmerged_prs,
         sum(CASE WHEN merged_date IS NOT NULL THEN direct_cost_usd ELSE 0 END) AS cost_on_merged,
         sum(CASE WHEN merged_date IS NULL AND closed_date IS NOT NULL THEN direct_cost_usd ELSE 0 END) AS cost_on_closed
  FROM yz_pr WHERE closed_date IS NOT NULL GROUP BY week
) o ON o.week = s.week;

-- Merge queue stints: each add paired with the next removal (reason: merged, manual, failed_checks, ...).
CREATE OR REPLACE VIEW yz_queue_stint AS
WITH a AS (SELECT repo, number, at, ROW_NUMBER() OVER (PARTITION BY repo, number ORDER BY at) AS k
           FROM yz_pr_events WHERE kind = 'AddedToMergeQueueEvent'),
     r AS (SELECT repo, number, at, detail, ROW_NUMBER() OVER (PARTITION BY repo, number ORDER BY at) AS k
           FROM yz_pr_events WHERE kind = 'RemovedFromMergeQueueEvent')
SELECT a.repo, a.number, a.k AS entry, a.at AS added_at, r.at AS removed_at, r.detail AS outcome,
       TIMESTAMPDIFF(SECOND, a.at, r.at) / 60.0 AS minutes
FROM a LEFT JOIN r ON r.repo = a.repo AND r.number = a.number AND r.k = a.k;

-- CI per week. Runner hours come from sampled jobs and are scaled by runs / sampled runs.
CREATE OR REPLACE VIEW yz_ci_week AS
WITH r AS (
  SELECT DATE_SUB(DATE(created_at), INTERVAL WEEKDAY(created_at) DAY) AS week, yz_ci_runs.* FROM yz_ci_runs
), s AS (
  SELECT week, count(*) / nullif(sum(jobs_sampled), 0) AS scale FROM r WHERE status = 'completed' GROUP BY week
), j AS (
  SELECT r.week, j.hosted, j.conclusion,
         TIMESTAMPDIFF(SECOND, j.started_at, j.completed_at) / 3600.0 AS runner_h,
         TIMESTAMPDIFF(SECOND, j.created_at, j.started_at) / 60.0 AS queue_min
  FROM yz_ci_jobs j JOIN r ON r.repo = j.repo AND r.run_id = j.run_id WHERE j.started_at IS NOT NULL
)
SELECT r.week, count(*) AS runs,
       avg(r.conclusion = 'failure') AS failed_share,
       avg(r.conclusion = 'cancelled') AS cancelled_share,
       avg(r.attempt > 1) AS rerun_share,
       sum(r.event = 'merge_group') AS merge_queue_runs,
       sum(r.event = 'merge_group' AND r.conclusion = 'failure') AS merge_queue_failed_runs,
       (SELECT sum(runner_h) FROM j WHERE j.week = r.week AND j.hosted = 0) * max(s.scale) AS self_hosted_runner_h,
       (SELECT sum(runner_h) FROM j WHERE j.week = r.week AND j.hosted = 1) * max(s.scale) AS github_hosted_runner_h,
       (SELECT sum(runner_h) FROM j WHERE j.week = r.week AND j.conclusion IN ('failure', 'cancelled'))
         / nullif((SELECT sum(runner_h) FROM j WHERE j.week = r.week), 0) AS failed_runner_time_share,
       (SELECT avg(queue_min > 5) FROM j WHERE j.week = r.week AND j.hosted = 0) AS self_hosted_queue_over_5min_share
FROM r JOIN s ON s.week = r.week GROUP BY r.week;
