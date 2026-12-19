# agentic-metrics (working name)

A measurement framework and a small local CLI for agentic software delivery.

- **Framework**: [docs/FRAMEWORK.md](docs/FRAMEWORK.md) — five dimensions, base metrics, and
  composite metrics that decompose (cost per outcome = Overhead × Intensity ÷ Yield).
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

Supported today: Claude Code transcripts, Codex CLI rollouts, GitHub pull requests.
Status: v0, private.
