<p align="center">
  <img src="https://raw.githubusercontent.com/Xipher-Labs/yamazumi/main/docs/brand/logo.svg" alt="yamazumi" width="320">
</p>

<p align="center">
  <strong>Measure what agentic software delivery costs, per change that ships and stays.</strong><br>
  Open-source, self-hosted, no runtime dependencies.
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Xipher-Labs/yamazumi/main/docs/assets/reports.png" alt="Delivery report: cost per delivered change, spend by day, yield, intensity, latency and overhead (synthetic demo data)" width="820">
</p>

---

Coding agents make changes cheap to start. Many of those changes are verified, reworked,
queued, discarded and run through CI again before one reaches production. Yamazumi follows
that trail. It charges every agent call to the pull request it served, adds the coordination
around it, and reports what each delivered change cost and where the time and money piled up.

A *yamazumi* (山積み) chart stacks the work of each stage so you can see where it accumulates.
That is what Yamazumi does for an agentic delivery system. The unit of analysis is the
delivery system, never a person: there are no individual rankings.

**You know what you spend on AI. What are you getting for it?**

We use [agentsview](https://github.com/kenn-io/agentsview) to index coding-agent sessions locally. Yamazumi reads usage metadata from that index and links it to pull requests, CI runs, and delivery outcomes.

## What you get

- **Cost per delivered change.** API-equivalent dollars and tokens per merged PR, direct and
  fully loaded with coordination, from Claude Code, Codex and 50+ agents (via
  [agentsview](https://github.com/kenn-io/agentsview)).
- **A decomposition you can act on.** `cost per delivered change = overhead × intensity ÷ yield`.
  Each factor points to a different fix: coordination, change size, or discarded work.
- **Where changes stop.** Merge-queue entries, removals and wait. CI runner hours, wait for a
  runner, failed and cancelled share, and billed usage. Lead time from staging to production,
  even without deployment records.
- **Before and after.** `yamazumi compare --cut <time>` measures a policy or CI change against
  the same-length window before it.
- **All work, not only what merged.** Spend on open PRs, closed PRs, reverted changes, branch
  work after a PR closed and work that never became a PR is reported, never dropped.
- **Cost per change, sliced any way.** By review tier, area label, priority, executor, author,
  size or team, with how much of each number rests on confident attribution.
- **Self-hosted runner sizing.** Runners per host, busy runners (P95 and peak from runner
  snapshots), runner occupancy next to vCPU demand against the host's vCPUs, cost per busy
  runner-hour, and how many runners and vCPUs keep P95 at 80%.
- **Month by month.** The last months side by side, with each month's agent-data coverage so a
  month whose session logs are gone is not read as cheap.
- **Interactive report.** Each month with its weeks inside, any two periods side by side, limits
  you set that mark the weeks breaking them, and every change behind the numbers. It is one HTML
  file, or a live page that redraws when new data is collected.
- **Reports for people.** A local dashboard (`yamazumi up`), a print-ready PDF report, Markdown,
  and optional Grafana dashboards over Apache DevLake.

## Quick start (one machine)

Requirements: Node.js ≥ 22.18, the GitHub CLI (`gh`) signed in, and agent logs on this
machine. [agentsview](https://github.com/kenn-io/agentsview) is optional and recommended;
it adds 50+ agents.

```bash
npm install -g yamazumi             # or prefix any command with: npx yamazumi

cd your-repo
yamazumi init                       # detects the repo, GitHub access and agent logs
yamazumi up                         # collect, attribute, check, then open the dashboard
                                    # on http://127.0.0.1:8788 (months and weeks at
                                    # /explore, full report at /report,
                                    # /report?days=90, /report.pdf); refreshes every 30 min
yamazumi explain --pr 123           # why one change cost what it cost
yamazumi months                     # the last three months side by side
```

No dependencies, and everything stays on your machine: agent transcripts and the database never
leave it. No real data yet? `yamazumi demo` builds a synthetic company to explore.

| Command | What it does |
|---|---|
| `breakdown --by tier,area,executor,size,team` | Cost per change by any dimension, with weekly P50/P90/P99 |
| `ci-cost` | CI wall-clock, runner and CPU hours, and dollars by week, runner class and workflow |
| `ci-savings` | Self-hosted CI against GitHub-hosted: share of the server, price per minute and cost of each runner class, and what GitHub, Depot, Blacksmith and Ubicloud would have charged |
| `ci-capacity` | Self-hosted sizing: runners, busy runners, occupancy, vCPU demand, cost per busy runner-hour |
| `ci-telemetry --telemetry FILE` | Summarize a local Prometheus `query_range` export: host CPU, pressure and related signals |
| `economics [--economics FILE]` | Experimental cohort costs: API equivalents, allocated cash, CI, rework and observational windows |
| `snapshot --out DIR --revision SHA` | Local SQLite checkpoint with the price book, fleet config and SHA-256 hashes |
| `replay --checkpoint DIR` | Rebuild change costs from a checkpoint using its ledger and historical prices |
| `watch:runners` | Snapshot self-hosted runners every minute, for exact busy-runner P95 and peak |
| `months [--months 3]` | Calendar months side by side, with how much agent data each month has |
| `ui` | The local dashboard alone, without collecting (`up --no-serve` collects without it) |
| `compare --cut <time>` | Before/after a process or CI change |
| `check` | Attribution invariants and anomaly detectors |
| `alerts [--send]` | Threshold rules over the last days, optionally posted to a webhook |
| `report --html r.html --pdf r.pdf` | Print-ready report |
| `report --interactive e.html [--anonymous]` | Interactive report in one file. It contains PR titles and numbers; `--anonymous` leaves them out |
| `export:dataroom --out dir` | Verifiable data-room bundle |
| `mcp` | MCP server for Claude Code, Codex, Cursor |

## Teams

Each machine runs agentsview plus `yamazumi agent`, which pushes **usage metadata only**
(no prompts, no code) to a self-hosted hub. The hub recomputes attribution and serves the
team's reports.

```bash
docker compose -f deploy/docker-compose.yml --profile team up -d yamazumi-hub
docker exec yamazumi-yamazumi-hub-1 node src/cli.ts hub add-member alice   # prints a token once
yamazumi agent install --hub https://hub.example.com --token yz_... --repo owner/name   # on each machine
```

Open `/app` on the hub and sign in with any user name and your member token as the password.
See [docs/TEAMS.md](docs/TEAMS.md) for the design, security model and options considered.

## How it measures

| Step | Source |
|---|---|
| Agent calls and tokens | agentsview's local index, or Yamazumi's Claude Code and Codex parsers; native OpenTelemetry from both agents |
| Pull requests and queue events | GitHub GraphQL timeline |
| CI | GitHub Actions runs (all) and jobs (a deterministic sample), GitHub billing API |
| Attribution | A six-rule ladder: branch, orchestrator dispatch, worktree, session, coordination, unattributed. Nothing is dropped |
| Cost | Tokens × published list prices (`config/prices.json`). An unknown price is reported as missing, never as zero |

Read more:

- [docs/FRAMEWORK.md](docs/FRAMEWORK.md): dimensions, base and composite metrics.
- [docs/ATTRIBUTION.md](docs/ATTRIBUTION.md): how a call is counted once and charged to a change.
- [docs/CI.md](docs/CI.md): CI time and cost, delivery to production, before/after.
- [docs/STACK.md](docs/STACK.md): what Yamazumi reuses and what it builds.
- [docs/TEAMS.md](docs/TEAMS.md): team mode.

## Change contract

The web report and `export:changes` share one format, one row per resolved change:

```csv
id,date,repo,direct_usd,coordination_usd,tokens,minutes,status
pr-1,2026-01-01,core,5,1,22000,40,kept
pr-2,2026-01-02,core,3,1,18000,20,discarded
```

`status` is `kept` (merged and not reverted after the observation window, 30 days by
default), `discarded` (closed unmerged, or reverted) or `pending` (still inside the window).
While changes are pending, yield and cost per delivered change are withheld.

## Status

v0, early. The CLI, attribution, CI and team hub are used daily on one production codebase
of about 2,000 merged agent PRs a month. Expect the data model to change before 1.0. The plan
is in [docs/RELEASE.md](docs/RELEASE.md).

## Contributing and security

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities
privately as described in [SECURITY.md](SECURITY.md).

## License and credits

Code: [MIT](LICENSE). The Yamazumi name, logo and mountain artwork are not covered by the code
license: see [NOTICE](NOTICE), which also lists third-party work Yamazumi builds on.

## Engineering economics (experimental)

Run `yamazumi economics --repo org/app --from 2026-01-01 --to 2026-02-01 --economics cohort.json`.
Omit the input file for model cohorts derived from direct calls. Mixed PRs remain separate.
Example synthetic input

```json
{
  "actualAgentUsd": 90,
  "changes": {
    "7": {"initiative":"catalog","feature":"search","task":"filters","agents":3,"retries":1,"interventions":0,"marginalUsd":2},
    "8": {"initiative":"catalog","feature":"search","task":"fix","correctionOf":7,"evidence":"confirmed"}
  },
  "windows": [
    {"stratum":"small fixes","hours":8,"agents":2,"kept":6,"usd":40},
    {"stratum":"small fixes","hours":8,"agents":4,"kept":8,"usd":65}
  ]
}
```

Use only agent spend attributable to this resolved PR cohort. The tool allocates that
amount once in proportion to API equivalents. Unpriced calls block allocation.
CI uses the existing workflow estimate. An unknown CI price blocks combined totals.
Change minutes sum PR lifetimes, which can overlap. Pending changes withhold per-kept
cost. A `correctionOf` link needs `evidence` of `confirmed` or `inferred`. The rework
share counts confirmed links only and is a lower bound when annotations are incomplete.
Hotfix labels are counted, not treated as confirmed corrections. Complexity defaults to
changed lines unless the annotation names a class. Use matched, non-overlapping windows
with comparable task complexity for marginal rates. These are observational differences.
Model and concurrency cohorts cannot establish causal effects. Units are USD and hours.
Invoice totals, when supplied, are allocated across the cohort and checked against that
same cash amount. They are not added on top of API equivalents.

## Reproducible local checkpoints

Use `yamazumi snapshot --repo org/app --revision "$(git rev-parse HEAD)" --out new-directory`
from the Yamazumi checkout with the matching build. The revision is operator supplied.
The SQLite backup contains **all repositories and private metadata in that database**.
Keep it local. Each checkpoint includes the price book, fleet config, runtime version
and SHA-256 hashes. The manifest records file names only, never the source paths of the
database, price book or fleet file. Keep the economics annotations separately alongside
the report. `yamazumi replay --checkpoint DIR --repo org/app` verifies the hashes, copies
the ledger to a temporary file, re-runs attribution and prices changes with the captured
price book. File permissions discourage edits but do not make a checkpoint tamper-proof.
The events log records observed pull-request and CI timestamps. It is not a substitute
for the ledger backup.
