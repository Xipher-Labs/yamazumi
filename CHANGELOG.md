# Changelog

All notable changes to this project are documented here. Metric definition changes are
always called out, because they change the numbers.

## Unreleased

- `snapshot` writes a local SQLite backup with the price book, fleet config and a hash
  manifest. It refuses to overwrite an existing directory and does not record source paths.
- Checkpoints now record attribution version 1, a historical price-book hash, an observed
  events log, and `yamazumi replay --checkpoint DIR` rebuilds change costs from that copy.
- `economics` groups resolved changes by initiative, feature, task, model, concurrency and
  complexity. It keeps API-equivalent cost, allocated cash, CI, marginal annotations and
  confirmed rework separate. Cash allocation is blocked when a call has no price. Window
  comparisons are observational.
- `ci-telemetry` summarizes a local Prometheus `query_range` export: mean, P95, peak,
  invalid samples, inferred step, alignment to the window, and timestamp gaps. It does
  not query Prometheus or open the ledger.
- **Metric change:** `ci-savings`, the PDF, the interactive report and the `ci_savings` MCP tool
  cover each configured host. A host name matches a complete runner token, and the longest match
  wins, so `ci-host-1` does not take `ci-host-10` jobs. The sampling margin is missing when a
  non-census workflow week has fewer than two observations. Snapshot CPU sizing uses concurrent
  assigned vCPUs; unknown sizes use that host's job average and are labelled as estimates.
- **Metric change:** a session whose GitHub remote names a different repository is no longer
  charged to this repository's pull requests, including coordination. `export:changes --as-of`
  bounds resolutions, reversions and token calls by event time, and `--to` is exclusive.
  Refreshing the agentsview collector keeps an existing session `repo_url`.
- **Metric change:** `compare` counts a merge group as green only when every observed run of
  that SHA in the window completed with `success`. Timed-out, failed, cancelled and still-running
  groups stay out of green latency. `collect:ci` pages through every job of a sampled run and
  leaves the run pending when a page is incomplete or the job count changes.
- Issue keys are no longer hardcoded to `LIC-N`. Config `issue_pattern` (default
  `[A-Z][A-Z0-9]+-\d+`) plus `#N` is used by GitHub collection, Orca dispatch refs and
  attribution.
- `compare` counts pull requests merged into the repository's base branch (most common
  `base_ref`, or `--base` / config `base`) instead of always using `staging`.
- The HTML report (`yamazumi up`, `report --html`) renders when attribution ran and agent spend
  is zero. It still asks for `attribute` only when attribution has never run.
- npm publish readiness: `prepublishOnly` builds and tests, and a `v*` tag workflow publishes
  `yamazumi` with provenance. This is the first npm release; the package is not on the registry yet.
- `ci-savings` also prices the same jobs at Depot, Blacksmith and Ubicloud, with a table of prices
  per minute, in the command, the PDF, the interactive report and the MCP tool. Prices, sources
  and the date they were read live in `config/runner-prices.json`. They are reviewed every quarter:
  a workflow opens an issue, and reports say so when the prices are over 100 days old.
- **Metric change:** `ci-cost` prices Ubicloud jobs at its premium runners, the default for new
  accounts (USD 0.001 per vCPU-minute, was 0.000625). Declare the class if yours uses standard ones.
- New charts in the PDF and the interactive report: what changed between two periods, output
  against cost week by week, a calendar of merges, the flow of agent spend, CI savings as
  countable blocks and added up by day, and price per thousand minutes. They replace most tables.
- **Metric change:** the PDF's runner time by outcome is scaled per workflow and week, like the
  rest of CI, instead of with one factor for the whole period, which overstated it.
- `ci-savings`: what a self-hosted CI server costs per minute of each runner class, and what
  GitHub-hosted runners would have charged for the same jobs, at the Linux x64 price of the same vCPUs. Also a "CI savings"
  report page, a section of the interactive report and the `ci_savings` MCP tool. Declare the
  server (`hosts`, with `from`), the vCPUs of each runner class (`classes`, with `name` and
  `mem_gb`), and optionally what each label asks for (`requests`) and jobs that only wait
  (`exclude_jobs`) in `ci-fleet.json`.
- `collect:ci` reads job details six runs at a time.
- CI time is shown in minutes instead of hours, with minutes per run and per merged change.
- **Metric change:** self-hosted jobs cancelled before a runner took them no longer count as
  runner time. Earlier reports overstated runner hours, CPU hours and the share of self-hosted
  cost that went to those jobs. A hosted job of exactly N minutes is billed N, not sometimes N + 1.
- `ci-capacity`: self-hosted sizing per host (runners, busy runners, occupancy, vCPU demand,
  cost per busy runner-hour and per CPU-hour, runners and vCPUs needed at P95, jobs never
  picked up). Also a "CI capacity" report page and the `ci_capacity` MCP tool.
- `collect:runners` and `watch:runners`: runner snapshots for exact busy-runner P95 and peak.
- `months`: calendar months side by side with agent-data coverage; a "Month by month" report
  page and the `month_by_month` MCP tool.
- `up` now keeps a local dashboard open (`/`, `/report`, `/report?days=90`, `/report.pdf`),
  snapshots runners every minute and re-collects every 30 minutes; `--no-serve` restores the
  old behavior, `--no-open` skips the browser.
- **Metric change:** sampled CI jobs scale by their workflow's sampling rate per week, not over
  the whole window, so a backfill sampled at 1 in 50 next to daily collection at 1 in 10 is
  weighted correctly. Per-change CI cost uses one model over every collected run.
- `collect:codex-state` (run by `collect` and `up`): Codex threads whose rollout files were
  cleaned up are recovered from Codex's state database, with the token split estimated from
  the same model's measured mix (`source = 'codex-state'`). Review checkouts named after their PR
  (`rv-4473-r1`) attribute to it when no branch was recorded.
- Prices for gpt-6-sol, gpt-6-astra, gpt-6-luna, gpt-5.6-sol and gpt-5.6-luna (LiteLLM).
- Interactive report: `report --interactive file.html` writes one self-contained page with each
  month and the weeks inside it, a comparison of any two periods, editable rules and every change
  behind the numbers. `--anonymous` leaves out the repository, PR numbers, titles, areas and executors.
- The local dashboard serves it at `/explore` and redraws it when new data is collected
  (`/events`, server-sent events). `up` now re-collects without blocking the dashboard.
- PDF report: a page of charts with each month and its weeks, the spread of cost per change, and
  how merge-queue entries ended each week.
- Alert metrics `ci_cancelled_share`, `merged_per_day` and `lead_time_p50_hours`. Rules edited in the
  interactive report download as an `alerts.json`.
- **Metric change:** cost per change (P50, P90, P99) for a period no longer includes changes merged
  on the day after it ends. In a month table, the first day of the next month was counted twice.
- Prices for claude-opus-5-6 and claude-sonnet-5-6 (LiteLLM). Until now they matched the older
  Opus 5 and Sonnet 5 keys, which overstated their cost.
- Report: weekly bars show "–" when under 60% of the week has agent data, the trend table lists
  covered weeks only, and chart labels and wide tables no longer overlap or clip in the PDF.
- Faster `explain` and dashboard on large ledgers (indexes on PR number; fixed join order).

## 0.3.0 — 2026-12-20

- `init` and `up`: from a clone to a first report in two commands; config in
  `~/.config/yamazumi/config.json` supplies the default repository.
- `ci-cost`: CI wall-clock, runner and CPU hours (runner time × class vCPUs) and dollars.
  GitHub-hosted jobs are priced per started minute; self-hosted jobs carry the fleet's cost
  spread over CPU minutes, with idle capacity and utilization when the fleet's vCPUs are
  declared. Also in the report (with GitHub billing reconciliation), MCP, data room and per-PR
  CI cost.
- Web reports: tier, area and executor filters, and the period's most expensive changes with
  what they were, their rigor and why.
- `alerts`: threshold rules with an optional webhook, also evaluated daily on the hub.
- Data room: `trend.csv` (one row per month), and automatic monthly bundles on the hub
  (`--dataroom-dir`).
- CI cost covers third-party runner providers (Blacksmith, Depot, Namespace, Ubicloud,
  WarpBuild, RunsOn, Cirun): vCPUs from runner labels, per-vCPU-minute prices with dated
  defaults, per-second or per-minute billing; unknown prices are reported as unpriced hours.
- `queue`: merge-queue health (groups built per merge, cancelled and failed share, green-group
  P50/P90, slowest merge_group workflows and jobs, removals by reason).
- `explain` adds the PR's CI cost and the total; collect:github is incremental.
- MCP tools: `ci_cost`, `merge_queue_health`, `monthly_trend`, `delivery_alerts`.

## 0.2.0 — 2026-12-20

- `yamazumi mcp`: Model Context Protocol server over stdio with read-only tools
  (delivery_summary, cost_by_dimension, cost_percentiles_by_week, most_expensive_changes,
  explain_change, attribution_checks, compare_before_after). No SDK, no dependencies.
- Agent skill in `integrations/skills/yamazumi`.
- `export:dataroom`: report, metrics.json, changes.csv, checks.json, METHODOLOGY.md and a
  SHA-256 MANIFEST.json.
- `yamazumi demo`: deterministic synthetic ledger (another-boring-company/checkout) for trying
  everything, with a week-long CI incident (a flaky E2E test).
- `explain` and the report name CI causes: failed runs, re-runs and merge-queue ejections by
  failing checks; the weekly trend shades CI-incident weeks and shows the failed-run share.

## 0.1.0 — 2026-12-20

First public version. This is the first npm release of `yamazumi`.

- Collection:
  - agentsview (50+ agents);
  - Claude Code and Codex transcripts and OpenTelemetry;
  - Orca dispatch records;
  - GitHub pull requests with merge-queue timeline events;
  - GitHub Actions runs and sampled jobs;
  - GitHub billing usage.
- Attribution: a six-rule ladder (branch, orchestrator dispatch, worktree, session,
  coordination, unattributed) and activity-based allocation of coordination to PRs.
- Metrics:
  - cost per delivered change = overhead × intensity ÷ yield;
  - CI runner hours, runner wait, failed and cancelled share, fleet cost per merged PR;
  - DORA-style delivery from promotion PRs.
- `compare`: before/after metrics around a change.
- `report --html/--pdf`: a print-ready delivery report in the Yamazumi look, covering all
  work (open, closed, reverted, after-close, no PR), cost per change by dimension, outliers,
  merge queue and CI. `--pdf` uses a local Chrome, Chromium or Edge.
- `check`: attribution invariants (exit 2 on failure) and anomaly detectors, run after every
  `attribute`, on the hub, and printed in the report.
- Attribution: only sessions that worked in the repository (directory, PR branch, dispatch,
  commit trailer) can charge its PRs; sessions that bounce between branches are orchestrators;
  dispatched work after the PR closed is not charged to it. **Metric change.**
- `explain --pr N`: why a change cost what it cost (sessions, token mix, size, review rounds,
  queue entries, time open). `breakdown` and the report show weekly P50/P90/P99 of cost per
  merged change instead of averages, and the report lists the most expensive merged changes
  with what they were, their rigor and why.
- Attribution: sessions with evidence on 30+ PRs (orchestrators) are coordination even while
  standing in a PR's worktree; they had been charging campaign orchestration to whichever PR
  branch they were on. **Metric change.**
- `breakdown`: cost per change by tier, executor, area, label family, priority, author, size,
  week or team, with attribution coverage, CI cost per change and the most expensive changes.
- Attribution: work on a branch after its PR closed is no longer charged to it (it was a
  24-hour grace); promotion PRs are not counted as changes. **Metric change.**
- Commit trailer `Agent-Session: [tool/]<session id>` links a session to its PR (strongest
  session evidence).
- `export:changes`: the change contract `id,date,repo,direct_usd,coordination_usd,tokens,minutes,status`.
- Web reports (`yamazumi ui` locally; `/app` on the hub with a member token).
- Team mode: self-hosted hub with per-member tokens and a metadata-only push agent.
- Optional export to Apache DevLake with Grafana dashboards.
