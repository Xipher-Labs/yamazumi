# Yamazumi for individuals and teams

Status: proposed (2026-12-20). Decision record for how Yamazumi collects data on each
machine and how a team gets a shared view.

## Requirements

1. One install path for an individual; a team adds a hub, not a different product.
2. Works with flat subscriptions (Claude Max, ChatGPT/Codex plans), not only API keys.
3. Covers the agents people actually use, including ones Yamazumi never wrote a parser for.
4. Keeps per-call context (repo, branch, PR links, parent session): without it there is
   no attribution, only token totals.
5. Team privacy by default: the hub receives usage metadata, never prompts or code,
   unless a team explicitly opts in.
6. Self-hostable; no data leaves the team's infrastructure.

## Options considered

| Option | Subscriptions | Agents covered | Repo / branch / PR context | Privacy | Verdict |
|---|---|---|---|---|---|
| LLM gateway / proxy (e.g. LiteLLM) | No: subscription CLIs authenticate with OAuth to the vendor and cannot be routed through a key-based proxy | Only API-key traffic | None: the proxy sees requests, not worktrees | Proxy sees all prompts | Rejected |
| Central OpenTelemetry collector | Yes | Claude Code, Codex (native); few others | Session id only, no cwd or branch | Good (prompts redacted by default) | Complement, not the base |
| Per-machine transcript indexer + push (agentsview) | Yes | 50+ agents, incl. Claude Code, Codex, Cursor, Hermes, Grok, DeepSeek harness | Yes: cwd, git branch, PR links, parent session, per-message usage with dedup keys | Its PostgreSQL push uploads full sessions, messages and tool calls | Base collector, with a metadata-only push |
| Write our own parsers | Yes | Only what we maintain | Yes | Ours to choose | Rejected: agentsview already does it better |

Reference points: the Builder Index (aiworthusing.com) uses the same shape, a small
reporter (tkmx-client, Apache-2.0) that reads agentsview's local index and uploads daily
per-model usage every two hours via launchd/systemd. It ranks people by tokens; Yamazumi
measures outcomes (cost per merged change, yield, overhead), which needs PR attribution
and delivery data the Builder Index does not collect.

## Decision

```
 each machine                                   team hub (one docker compose)
 ┌──────────────────────────┐                   ┌──────────────────────────────────────┐
 │ agents (Claude, Codex,…) │                   │ yamazumi-hub  API + attribution +    │
 │        │ transcripts      │  HTTPS, token     │               metrics + reports      │
 │ agentsview (local index) │ ────────────────▶ │ PostgreSQL    usage + delivery facts │
 │        │ SQLite          │  usage metadata   │ DevLake       GitHub PRs, CI, DORA   │
 │ yamazumi agent (push)    │  only             │ Grafana       dashboards             │
 └──────────────────────────┘                   │ OTLP endpoint optional native OTel   │
                                                └──────────────────────────────────────┘
```

- **Collector: agentsview**, unmodified. It already indexes every supported agent into
  local SQLite with branch, cwd, PR links, parent sessions and deduplicated usage.
- **`yamazumi agent`**: a small push service (launchd/systemd, like tkmx-client) that
  reads the local agentsview database and sends only usage metadata to the hub: session
  id, machine, agent, model, timestamps, token counts, cost, repo, branch, PR links,
  parent session. Never message text, tool output or file contents.
- **Hub: one compose file**: Yamazumi API and attribution engine, PostgreSQL, DevLake
  for GitHub and CI, Grafana. The hub also accepts native OpenTelemetry from members who
  cannot run the agent.
- **Individual mode** is the same compose on a laptop, reading agentsview's local
  database directly with no push step.
- **Teams that want full transcripts** in a shared UI can additionally use agentsview's
  own `pg push` and `pg serve`; that is opt-in and outside Yamazumi's default.

What this retires in Yamazumi: the Claude Code and Codex transcript parsers
(src/collectors/claude.ts, codex.ts) once agentsview parity is verified. What stays:
orchestrator adapters (Orca), attribution, PR lifecycle events, metrics, reports.

## Running it

Hub (on a server, behind a TLS reverse proxy):

```bash
cd deploy && cp .env.example .env        # set YAMAZUMI_REPO and GITHUB_TOKEN (read-only scopes)
docker compose --profile team up -d yamazumi-hub
docker compose exec yamazumi-hub node src/cli.ts hub add-member alice --members /data/hub-members.json
```

Each member (token shown once by `add-member`):

```bash
# agentsview indexes the local agent logs; run it natively, not in a container with
# bind-mounted folders (SQLite WAL over macOS bind mounts crashes with SIGBUS).
yamazumi agent install --hub https://yamazumi.example.com --token yz_... \
  --repo owner/name --collector agentsview
```

The agent runs every 15 minutes (launchd on macOS, a systemd user timer on Linux),
re-sends the last 3 days idempotently, and stores its token in
`~/.config/yamazumi/agent.json` with mode 0600.

Hub security in v0: per-member bearer tokens stored as SHA-256 hashes and compared in
constant time; 64 MiB request cap; a member cannot overwrite another member's rows;
paths (cwd) and branch names are sent because attribution needs them.

## Parity check (2026-12-20, one machine, 12–19 Dec)

- Claude Code: on the 20,945 responses both collectors saw, token counts are identical
  (0 rows differ). agentsview found 5,865 more responses that Yamazumi's parser had missed
  (a coordinator session outside the folders it was pointed at): a strict superset.
- Codex: daily totals within 0.1–0.6% on full days.
- Attribution with agentsview (sub-agents folded into their parent, PR mentions extracted
  locally): direct 43.7%, coordination 46.0%, unattributed 10.2% of output, versus 52.1 /
  41.5 / 6.4% with Yamazumi's parsers. The difference is the branch: agentsview keeps one
  branch per session, Yamazumi's parser one per call (rule 1 drops from 7.1% to 2.3%).
  Upstream candidate: per-message cwd/branch in agentsview (Claude transcripts carry them).

Default collector: `auto` = agentsview when its archive exists, else Yamazumi's parsers.

## Open questions

- Parity check: agentsview totals versus Yamazumi's validated ledger for the same window.
- Per-call branch: agentsview stores the branch per session; Yamazumi currently uses
  per-call branch for rule 1. Measure how much attribution moves to rule 3/4 without it.
- Identity: map machines and agent accounts to people for team views (hub-side config).
