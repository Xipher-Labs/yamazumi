# Yamazumi

A measurement framework and a small local CLI for agentic software delivery.

- **Framework**: [docs/FRAMEWORK.md](docs/FRAMEWORK.md) — five dimensions, base metrics, and
  composite metrics that decompose (cost per outcome = Overhead × Intensity ÷ Yield).
- **Stack**: [docs/STACK.md](docs/STACK.md) — reuses agent OpenTelemetry, an OTel
  Collector and Apache DevLake; Yamazumi adds attribution and composite metrics.
- **Teams**: [docs/TEAMS.md](docs/TEAMS.md) — agentsview on each machine, a metadata-only
  push agent, and a self-hosted hub.
- **CI**: [docs/CI.md](docs/CI.md) — GitHub Actions runs, sampled jobs and billed usage:
  runner hours, queue wait, failed and re-run share, and cost per merged PR.
- **Release plan**: [docs/RELEASE.md](docs/RELEASE.md) — from private repo to a public v0:
  frontend, change contract, packaging and the owner's decisions.
- **Brand and frontend**: [docs/brand/](docs/brand/) (manual v3.1, logo) and [web/](web/)
  (landing, reports and docs prototype; `node web/build.cjs && node web/test-ui.cjs`).
- **Attribution method**: [docs/ATTRIBUTION.md](docs/ATTRIBUTION.md) — how agent tokens are
  counted once and charged to pull requests.

Everything runs locally. Agent logs and the SQLite database never leave the machine; the
repository holds code and method only.

```bash
# Node >= 22.18 (native TypeScript + node:sqlite), no dependencies. Needs `gh` for GitHub.
node src/cli.ts collect:local  --repo owner/name
node src/cli.ts collect:github --repo owner/name --since 2026-08-13
node src/cli.ts attribute      --repo owner/name
node src/cli.ts report         --repo owner/name --from 2026-11-20 --to 2026-12-20 --out out/report.md
```

Supported today: Claude Code and Codex (OpenTelemetry and transcripts), Orca dispatch records,
GitHub pull requests, export to Apache DevLake.
Status: v0, private.
