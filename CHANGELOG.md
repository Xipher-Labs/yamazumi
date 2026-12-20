# Changelog

All notable changes to this project are documented here. Metric definition changes are
always called out, because they change the numbers.

## 0.1.0 — 2026-12-20

First public version, published to npm as `yamazumi`.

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
- `export:changes`: the change contract `id,date,repo,direct_usd,coordination_usd,tokens,minutes,status`.
- Web reports (`yamazumi ui` locally; `/app` on the hub with a member token).
- Team mode: self-hosted hub with per-member tokens and a metadata-only push agent.
- Optional export to Apache DevLake with Grafana dashboards.
