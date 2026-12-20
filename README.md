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
- **Reports for people.** A print-ready PDF report, a self-contained web report
  (`yamazumi ui`), Markdown, and optional Grafana dashboards over Apache DevLake.

## Quick start (one machine)

Requirements: Node.js ≥ 22.18, the GitHub CLI (`gh`) signed in, and agent logs on this
machine. [agentsview](https://github.com/kenn-io/agentsview) is optional and recommended;
it adds 50+ agents.

```bash
npm install -g yamazumi            # or run any command with: npx yamazumi <command>

yamazumi collect   --repo owner/name   # agent usage, OTel, GitHub PRs, CI runs, billing
yamazumi attribute --repo owner/name   # charge calls to pull requests
yamazumi report    --repo owner/name --out report.md
yamazumi report    --repo owner/name --html report.html --pdf report.pdf   # print-ready report
yamazumi breakdown --repo owner/name --by tier,area,executor,size        # cost per change by dimension
yamazumi ui        --repo owner/name   # web report on http://127.0.0.1:8788
```

The package has no dependencies. From a clone, `node src/cli.ts <command>` runs the
TypeScript sources directly (Node's built-in type stripping and `node:sqlite`).
Everything stays on your machine. Agent transcripts and the database never leave it.

## Agents and data rooms

- **MCP server:** `yamazumi mcp` lets Claude Code, Codex, Cursor or any MCP client ask for cost
  per change, outliers, explanations, checks and before/after comparisons.
- **Agent skill:** `integrations/skills/yamazumi/SKILL.md`.
- **Data room:** `yamazumi export:dataroom --out dir` writes a verifiable bundle: report PDF,
  metrics.json, changes.csv, checks, methodology, and a SHA-256 manifest.
- **Try it:** `yamazumi demo` builds a synthetic ledger to explore all of it.

See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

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
