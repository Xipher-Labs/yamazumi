# Integrations

## MCP server

`yamazumi mcp` speaks the Model Context Protocol over stdio, so any MCP client can query the
local ledger. The tools are read-only:

| Tool | What it answers |
|---|---|
| `delivery_summary` | Spend by outcome, cost per merged change, overhead |
| `cost_by_dimension` | Cost per change by tier, area, label, priority, executor, author, size, week or team |
| `cost_percentiles_by_week` | P50 / P90 / P99 / max per merged change, week by week |
| `most_expensive_changes` | The costliest changes and their signals |
| `explain_change` | Why one PR cost what it cost |
| `attribution_checks` | Invariants and anomalies |
| `compare_before_after` | Same-length windows around a change |
| `ci_cost` | CI time and money by week, runner class and workflow |
| `monthly_trend` | One row per month (CSV) |
| `delivery_alerts` | Alert rules over the last days |

Claude Code:

```bash
claude mcp add --scope user yamazumi -- npx -y yamazumi mcp --repo owner/name
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.yamazumi]
command = "npx"
args = ["-y", "yamazumi", "mcp", "--repo", "owner/name"]
```

Cursor and other clients (`mcp.json`):

```json
{ "mcpServers": { "yamazumi": { "command": "npx", "args": ["-y", "yamazumi", "mcp", "--repo", "owner/name"] } } }
```

Use `--db <path>` to point the server at a hub database or at the demo
(`yamazumi demo` writes `~/.local/share/yamazumi/demo.db`).

## Agent skill

`integrations/skills/yamazumi/SKILL.md` teaches an agent when and how to use the tools, and the
reporting rules: percentiles, not averages; API-equivalent dollars; nothing dropped; no
individual rankings. For Claude Code, copy the folder to `~/.claude/skills/yamazumi/`.

## Data room

`yamazumi export:dataroom --repo owner/name --out dataroom/2026-12 --from 2026-12-01 --to 2027-01-01`
writes a verifiable bundle:

| File | Purpose |
|---|---|
| `report.pdf`, `report.html` | The report for people (PDF when Chrome, Chromium or Edge is installed) |
| `metrics.json` | Machine-readable summary, weekly percentiles, cost by dimension, checks |
| `changes.csv` | One row per resolved change (the public change contract) |
| `checks.json` | Attribution invariants and anomalies at export time |
| `trend.csv` | One row per month: merged changes, cost per merged change (and P50/P90/P99), overhead, share that did not merge, CI USD, queue yield |
| `METHODOLOGY.md` | Framework, attribution rules and CI method, as documented at export time |
| `MANIFEST.json` | SHA-256 of every file, ledger fingerprint and tool version |

Suggested data-room layout, one folder per month plus a running index:

```
Data room / Engineering / AI-assisted delivery /
  README.pdf                     what Yamazumi measures, in one page
  2026-11/  report.pdf metrics.json changes.csv checks.json METHODOLOGY.md MANIFEST.json
  2026-12/  …
  trend.csv                      one row per month: cost per merged change P50/P90, overhead, yield
```

What investors usually ask, and where the bundle answers it:
- What does one delivered change cost, and is it falling? Weekly percentiles and the monthly
  trend.
- How much agent work is wasted? Spend that did not merge, CI runner time on failed or
  cancelled runs, and merge-queue yield.
- Is it measured honestly? Checks, methodology, the manifest hashes, and the fact that
  unattributed spend is shown rather than dropped.
- Did a process change work? `compare` before and after.

On a team hub, `yamazumi hub serve --repo owner/name --dataroom-dir /data/dataroom` writes each
closed month's bundle automatically (checked every 6 hours, written once). `yamazumi
export:trend` prints the monthly trend on its own.

Aggregates only: no prompts, code, transcripts or session contents leave the ledger.

## Alerts

`yamazumi alerts` evaluates rules over the last days and exits with status 3 when any fires.
`--send` posts the text to a webhook (Slack-compatible `{"text": ...}`). A hub with a webhook
configured checks once a day. Rules live in `~/.config/yamazumi/alerts.json`:

```json
{
  "days": 7,
  "webhook": "https://hooks.slack.com/services/...",
  "rules": [
    { "metric": "p90_cost_per_change_usd", "above": 40 },
    { "metric": "ci_failed_share", "above": 0.2 },
    { "metric": "not_merged_share", "above": 0.3 },
    { "metric": "queue_yield", "below": 0.6 },
    { "metric": "invariant_failures", "above": 0 }
  ]
}
```

Metrics:
- `cost_per_merged_change_usd`;
- `p50_cost_per_change_usd` and `p90_cost_per_change_usd`;
- `not_merged_share`;
- `overhead`;
- `ci_failed_share`;
- `queue_yield`;
- `invariant_failures`.

Without a file, the defaults are: invariants failing, not-merged share above 30%, CI failure
share above 20%, and queue yield below 0.6.
