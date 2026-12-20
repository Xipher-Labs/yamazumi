# Release plan: toward v0

Status: 2026-12-20. The repository is public under Xipher-Labs. Publishing to npm and to a
container registry still waits for the owner's confirmation.

## What exists and what the frontend handoff adds

| Piece | Today | Frontend handoff v3.1 (`docs/FRONTEND-HANDOFF.md`) |
|---|---|---|
| Collection | CLI: agentsview, OTel, Orca, GitHub, Actions, billing | Same sources, named as connectors with states (not set up, authorizing, syncing, up to date, incomplete, revoked) |
| Attribution and metrics | Ledger, 6-rule attribution, coordination allocation, DuPont identity, CI, DORA from promotions | The same identity: overhead × intensity ÷ yield. Yield measured after an observation window |
| Team mode | Hub container (SQLite, per-member tokens) + metadata-only push agent | One server with workspaces, scheduler and API `/api/v1/workspaces/{id}` |
| UI | Grafana over DevLake, Markdown reports | Self-contained landing, reports and docs (`web/`), no dependencies, deterministic demo |
| Distribution | `node src/cli.ts` from a clone | Public repo, `docker compose up`, docs built from versioned Markdown |

The handoff's server and the hub are the same component. The plan grows the hub instead
of adding a second service. DevLake and Grafana stay optional extensions
(`YZ_DEVLAKE_URL`, `YZ_GRAFANA_URL`), as the handoff already proposes.

## Gaps to close before v0

1. **Change contract.** The UI imports one row per change:
   `id,fecha,repo,directo,coordinacion,tokens,minutos,estado`. Yamazumi needs
   `export:changes` (CSV and JSON) from the ledger, plus workspace, observation date,
   provenance, coverage and rule version for the service.
2. **Change state with an observation window.** `vigente` (delivered and kept),
   `descartado` (closed without merging, or reverted), `pendiente` (still inside the window,
   `YZ_RETENTION_DAYS`, default 30). Needs the revert and hotfix classifier that is
   already on the list. Until a revert rule is testable, merged changes inside the window
   stay `pendiente`, and yield and cost per delivery are withheld, as the handoff asks.
3. **Unknown is not zero.** Unattributed spend and coverage are shown on their own; a
   missing cost is "no data", never 0.
4. **Hub serves the UI.** `GET /` landing, `/demo` synthetic demo, `/app/reportes` real data
   from the hub's own database, `/docs` built from `docs/`.
5. **Scheduler.** Preliminary report the day after each cut at `YZ_REPORT_TIME`, final
   report when the window closes, versioned and idempotent per workspace, scope,
   frequency, start and rule version. HTML, CSV and PDF from the same snapshot.
6. **Configuration from one schema.** `YZ_*` variables (handoff § 3) validated at start;
   `.env.example` and the docs table generated from the same schema.

## Distribution

| Channel | For | Work |
|---|---|---|
| npm `yamazumi` (`npx yamazumi`) | Individuals: CLI and push agent | Build `src/*.ts` to JS on publish. Node does not strip types inside `node_modules`. Keep zero runtime dependencies |
| Container image on GHCR | Teams: hub + UI | Existing Dockerfile; multi-arch build in CI |
| `compose.yaml` at the repo root | Teams: hub, optional collector, optional DevLake | Profiles: `hub` (default), `otel`, `devlake` |
| agentsview | Local collection | Separate Go binary. `yamazumi init` detects it, or prints the verified install command |

The names `yamazumi` and `@yamazumi/cli` are free on npm as of 2026-12-20.

## Repository hygiene for a public release

- Files: README with screenshot and quick start, LICENSE (MIT, code), NOTICE (fonts under
  OFL, mark and engraving reserved), CONTRIBUTING, SECURITY, CHANGELOG.
- CI on every PR:
  - unit tests for attribution, coordination allocation, CI sampling and the metrics
    identity;
  - the frontend's `node web/build.cjs && node web/test-ui.cjs`;
  - link check;
  - example validation;
  - a clean-clone install run.
- Release: tag `vX.Y.Z`, publish npm and GHCR from CI with provenance, CHANGELOG entry,
  metric rule version recorded in every report.
- Fixtures: synthetic only.
  - Expected values from the handoff: the two-row October 2025 fixture gives USD 10.00 per
    delivery, 50% yield, 40,000 tokens and 30 min median.
  - The October 2026 demo gives 143 produced, 116 kept, USD 806.01 total and USD 6.95 per
    delivery.
- Exclusions: the `out/` directory, data from any real repository, private configuration and credentials
  never enter public artifacts.

## Phases

| Phase | Scope | Exit check |
|---|---|---|
| 0.1 (done 2026-12-20) | `web/` in English, `export:changes`, `yamazumi ui` and the hub serve the reports with real data, unit tests and CI | A real codebase's month renders from the ledger; CI green |
| 0.2 | JS build, private npm dry run, GHCR image, root `compose.yaml`, `YZ_*` schema, docs from Markdown | Clean clone to first report using only the docs |
| 0.3 | Observation window and change states, revert rule, scheduler, HTML/CSV/PDF snapshots | Two consecutive weekly closes reproduce by hand |
| v0 (public) | Legal checks, another person runs the clean-clone test, owner confirms | Owner confirms the organization, repository visibility, npm and GHCR |

## Owner decisions (2026-12-20)

| Topic | Decision |
|---|---|
| Language | English everywhere: code, docs, UI, site and brand copy. The Spanish UI in `web/` and `docs/FRONTEND-HANDOFF.md` get translated in phase 0.1 |
| Rights | The mark, the engraving and the prototype are the owner's, made with AI tools. NOTICE reserves the mark; code stays MIT. Purely AI-generated images may get weak copyright protection in some jurisdictions, so the mark is protected as a trademark, not by copyright on the art |
| Deployment | Self-hosted for v0. Workspaces stay in the data model so a hosted option remains possible later |
| Public repository | `Xipher-Labs/yamazumi`, public and open source since 2026-12-20 (transferred from `f0x1777`) |

## Next (as of 2026-12-20, evening)

Done in 0.3.0:
- `init` and `up`;
- CI cost (time, CPU, money);
- web filters and the costliest changes;
- alerts;
- monthly data-room bundles and `trend.csv`;
- incremental GitHub sync;
- merge-queue health.

Next:
1. Publish 0.3.0 to npm (owner, 2FA) and connect a domain.
2. Attribution coverage. About half of merged changes have no direct spend:
   - adopt the `Agent-Session` commit trailer;
   - use per-message branch once agentsview #4165 lands.
3. Confirm the real vCPUs of each runner class and of the fleet, to get exact CPU hours, idle
   capacity and utilization.
4. Per-test failure ranking for merge_group: read failed-job logs for the sampled runs.
5. Host CPU (Prometheus/node_exporter) next to job-duration inflation.
6. Before/after: the merge-queue policy and CI fixes, with at least a week per side.
