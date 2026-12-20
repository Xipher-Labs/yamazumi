---
name: yamazumi
description: Answer questions about what agentic software delivery costs, from the Yamazumi ledger — cost per merged change, where agent spend went (merged, open, closed, no PR), why a pull request was expensive, cost by tier/area/executor/team, weekly P50/P90/P99, merge-queue and CI waste, before/after a process change, and data-room exports. Use when the user asks about agent or token cost, cost per PR, expensive PRs, delivery efficiency, CI or merge-queue waste, or investor reporting on AI-assisted delivery.
---

# Yamazumi

Yamazumi charges every coding-agent call to the pull request it served and reports what each
delivered change cost. Prefer the `yamazumi` MCP tools when they are connected. Otherwise run the
CLI (`yamazumi …`, or `npx yamazumi …`, or `node src/cli.ts …` from a clone).

## Answering

1. Start with the period summary: MCP `delivery_summary`, or `yamazumi report --repo R --out r.md`.
2. Narrow down:
   - by dimension: `cost_by_dimension` / `yamazumi breakdown --by tier,area,executor,size`;
   - over time: `cost_percentiles_by_week`;
   - outliers: `most_expensive_changes`.
3. For one PR, use `explain_change` / `yamazumi explain --pr N`. It shows the sessions that paid
   for the PR, the token mix and the drivers.
4. Before quoting numbers, run `attribution_checks` / `yamazumi check`. If an invariant failed,
   say so: the numbers are not reliable until it is fixed.
5. For trends, use `month_by_month` / `yamazumi months --months 3`. Check each month's agent-data
   coverage first: under 60% means session logs are gone, so compare delivery and CI there, not cost.
6. For CI, use `ci_cost` (time and dollars), `merge_queue_health` and `ci_capacity` (self-hosted
   sizing: occupancy and vCPU demand side by side; P95 needs runner snapshots).
7. For a process change, use `compare_before_after` / `yamazumi compare --cut <time>` or
   `--cut-after-prs 1,2,3`. Compare at least a week on each side.

## Reporting rules

- Dollars are API-equivalent list prices, not a subscription bill. Say so.
- Quote percentiles (P50, P90, P99), not averages, for cost per change.
- Report work that did not merge (open, closed, reverted, after-close, no PR). Do not drop it.
- An unknown price is missing, never zero.
- Busy runners ÷ runners is not utilization when runners share a host; quote CPU demand too.
- Describe the delivery system, never rank people. Use "the verification step took 8 of 20
  minutes", not "the agent is slow".

## Outputs for people

- `yamazumi up`: collect, then a local dashboard on http://127.0.0.1:8788 (`/report?days=90`,
  `/report.pdf`).

- `yamazumi report --repo R --html r.html --pdf r.pdf`: print-ready report in the Yamazumi look.
- `yamazumi export:dataroom --repo R --out dir`: data-room bundle (report, metrics.json,
  changes.csv, checks.json, METHODOLOGY.md, MANIFEST.json with SHA-256 hashes).
- `yamazumi demo`: synthetic ledger (`another-boring-company/checkout`) for trying any of the above.
