# Contributing to Yamazumi

Thanks for helping. Yamazumi measures delivery systems, so changes are judged first on
whether the numbers stay correct and reproducible.

## Ground rules

- **No runtime dependencies.** The CLI and hub run on Node.js ≥ 22.18 with built-in
  TypeScript stripping and `node:sqlite`. A new dependency needs a strong reason in the PR.
- **Reuse before building.** If an established tool already collects or shows something
  (agentsview, OpenTelemetry, DevLake, Grafana), integrate with it.
- **Count once, never invent.** A token or a dollar is counted exactly once. Unknown is
  reported as unknown, never as zero. Nothing is silently dropped: unattributed spend is
  its own bucket.
- **Reasoning tokens are a subset of output tokens** for the providers we support. Never add
  them on top.
- **No individual rankings.** Metrics describe the delivery system, not people.
- **Privacy.** Collectors keep usage metadata. They never send prompts, code or tool output
  off the machine. Team push payloads stay metadata-only.
- **Synthetic data only** in tests, fixtures, docs and PR text. Never commit real usage
  exports or databases.

## Development

```bash
node --test test/*.test.ts                      # unit tests
cd web && node build.cjs && node test-ui.cjs    # web reports: build and calculation tests
node src/cli.ts                                 # usage
```

- Each change to attribution, pricing or a metric comes with a test that fails without it.
- A metric whose definition changes is a breaking change: note it in CHANGELOG.md.
- Keep docs in `docs/` in step with behavior. Write plainly and describe what is measured
  and how.

## Pull requests

- Use a conventional title, for example `feat(ci): …`, `fix(attribution): …`, `docs: …`.
- In the description, put the user-facing effect first, then why, what changed, what stays
  the same, and how you verified it.
- Keep PRs focused. CI must pass.

By contributing, you agree that your contributions are licensed under the MIT License.
