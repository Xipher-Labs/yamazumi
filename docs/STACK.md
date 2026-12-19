# Stack: reuse first, build only the gaps

Yamazumi is a measurement method plus a thin layer of glue. Everything that already
exists as a maintained open-source tool is reused.

```
Claude Code ─┐  native OpenTelemetry (api_request: tokens, cost, request id)
Codex ───────┤  native OpenTelemetry (codex.sse_event response.completed)
             ▼
   OpenTelemetry Collector (deploy/otel-collector.yaml) → local OTLP/JSON files
             ▼
   yamazumi collect:otel ┐
   transcripts (history) ┤→ SQLite ledger → attribute → export:devlake
   Orca orchestration.db ┘                                   ▼
GitHub ─→ Apache DevLake (PRs, reviews, CI, deployments, DORA) ─→ MySQL ─→ Grafana
                                     yz_calls, yz_pr, yz_week views ┘
```

| Need | Tool | Why |
|---|---|---|
| Agent tokens and cost, going forward | Claude Code and Codex native OpenTelemetry | First-party, per request, includes calls that never reach a transcript (titles, compaction, suggestions) |
| Telemetry transport | OpenTelemetry Collector (contrib) | Standard; can later fan out to ClickHouse or any OTLP backend |
| Delivery data and DORA | Apache DevLake | PRs, reviews, CI runs and deployments from GitHub, with DORA dashboards |
| Dashboards | Grafana (bundled with DevLake) | Already wired to the DevLake database |
| Cross-check for Claude history | CodeBurn (optional, not bundled) | Independent per-PR estimate for reconciliation |

What Yamazumi builds, because no tool covers it:

1. **Attribution.** Charging each model call to a pull request, with orchestrator and
   coordination spend kept visible instead of dropped (docs/ATTRIBUTION.md).
2. **History backfill.** Transcript collectors for the period before telemetry was on.
   They also carry per-call cwd and branch, which telemetry does not.
3. **Orchestrator adapter.** Read-only join of Orca's dispatch records (task → worker
   session → worktree → PR).
4. **Composite metrics.** SQL views that join cost with DevLake delivery data
   (deploy/sql/yamazumi-views.sql).

DevLake 1.0 also ships AI plugins (`claude_code`, `gh-copilot`, `cursor`, `kiro`). The
`claude_code` plugin reads Anthropic's organization analytics API (Team/Enterprise admin
key): daily per-user counts of sessions, commits, PRs and lines. It has no tokens, no
cost and no per-PR attribution, and does not cover individual subscriptions, so it
complements Yamazumi rather than replacing it.

The DevLake Grafana image ships an empty datasource file; `deploy/grafana/datasource.yml`
restores it (uid `devlake-mysql-api`), which also fixes DevLake's bundled dashboards.

Rejected after review: hosted LLM observability platforms (trace-oriented, no PR join,
cloud-only data), API-key cost dashboards (no subscription usage, no PR join).

## Run it

```bash
cd deploy && cp .env.example .env   # fill secrets; YAMAZUMI_DATA = absolute data dir
docker compose up -d                 # DevLake :4000 (config UI), Grafana :3002, OTLP :4317/:4318
```

Agent settings (user scope, never prompts):

- Claude Code `settings.json` → `env`: `CLAUDE_CODE_ENABLE_TELEMETRY=1`,
  `OTEL_METRICS_EXPORTER=otlp`, `OTEL_LOGS_EXPORTER=otlp`,
  `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317`.
  Also raise `cleanupPeriodDays`: the default deletes transcripts after 30 days.
- Codex `config.toml`:

  ```toml
  [otel]
  log_user_prompt = false
  exporter = { otlp-http = { endpoint = "http://localhost:4318/v1/logs", protocol = "binary" } }
  metrics_exporter = { otlp-http = { endpoint = "http://localhost:4318/v1/metrics", protocol = "binary" } }
  ```

Then:

```bash
node src/cli.ts collect        --repo owner/name   # transcripts + otel + orchestrator + GitHub
node src/cli.ts attribute      --repo owner/name
node src/cli.ts export:devlake --repo owner/name   # yz_ tables and views in DevLake's MySQL
```

## Privacy

Prompts are redacted by both agents unless explicitly enabled; Yamazumi never enables
it. The loader drops identity attributes (email, account ids). All ports bind to
127.0.0.1 and no data leaves the machine.
