# Yamazumi · Guide for the coding agent

## Goal

Turn the Yamazumi prototype into an open implementation that lets a team answer three questions. What does a change that ships and stays cost? How much work gets discarded? Where do time and spend pile up? The unit of analysis is the delivery system. Avoid individual rankings.

**Delivery requirement**: a public repository with all publishable code, the method, installation, the variables contract and complete documentation. The technical site has to sit alongside the landing page and let a reader go from the method to a first report. This prototype still has no server and no public URL. The public repository is [github.com/Xipher-Labs/yamazumi](https://github.com/Xipher-Labs/yamazumi). The code is MIT licensed; the Yamazumi mark and artwork are reserved (see NOTICE).

## 1. Running the delivered frontend

Open Yamazumi-Dashboard.html directly. Alternatively, unzip Yamazumi-Frontend.zip and run the following from its root with Node.js 22 or later, without installing packages.

```sh
node build.cjs
node test-ui.cjs
```

Open Yamazumi.html. The demo is deterministic, with a cutoff of December 20, 2026. Selections in the "Sources and schedule" panel are illustrative, last until the page reloads and never ask for keys. Local import does change the dataset. Export saves the summary for the current filter. "Print" uses the browser dialog.

| Working file | Responsibility |
|---|---|
| landing.src, main.js, art.js | Home page, calculator and interactive transformation of the engraving |
| dashboard.part, dashboard.css, dashboard.js | Reports, controls, side panel, responsive styles and printing |
| profile.js, series.cjs, engine.cjs | Chart, intervals and local demo rules |
| docs.part | Technical content, CSV example and proposed configuration |
| assets/ | Mountain, signature, fonts with their licenses and example PDF |
| build.cjs | Assembles a self-contained HTML version |

Edit the sources and rebuild. Keep the standalone HTML as the public demo even once the service exists.

## 2. Site map and user journey

| Prototype | Suggested production route | Behavior |
|---|---|---|
| Home | / | Navigation to the method, calculator, reports and docs. Allow exploring without an account. |
| #reports | /demo and /app/reports | Keep the example apart from the private workspace. Preserve date, repository filter and frequency while navigating. |
| Sources and schedule | /app/settings | Choose sources, see coverage, test sync and preview the schedule. Allow pausing or revoking. |
| #docs | /docs | Public technical guide with version, search once it grows, local and team installation. |
| #docs-install and #docs-env | /docs/installation and /docs/variables | Requirements, commands copied from the repository, references and diagnostics. |
| #docs-data | /docs/first-report | Download a minimal example, import it, validate the totals and explain errors. |
| #docs-repo | /docs/repository | Canonical GitHub link, stable version, license, contributing guide and issues. |

In production, allow moving from the demo to "Connect my team". Show the organization, the requested scope, the selected repositories and the last data received per source. Update the state only after the connection is confirmed. For each source, handle not configured, authorizing, syncing, up to date, incomplete and access revoked. Keep the last valid report if a connector fails, and mark its date.

## 3. Technical site and public repository

Keep a single source of truth in versioned Markdown inside the repository. Build /docs from those files on each release. Also publish instructions to install a given version without depending on the site. Show the "GitHub" link in the header and footer, pointing to github.com/Xipher-Labs/yamazumi. Include "Edit this page" and "Report an issue" on every article.

The public repository must contain at least the following.

- README.md with purpose, screenshot, quick start, requirements, compatibility, example and links to the method and the site.
- LICENSE (MIT for the code), NOTICE with attributions and the scope of trademark rights, CONTRIBUTING.md, SECURITY.md and CHANGELOG.md. Check redistribution permissions for the engraving, the typefaces and the marks before publishing.
- Web application, service, scheduler, migrations and connectors. Include lockfiles, Dockerfile, compose.yaml, .env.example without secrets and synthetic examples.
- docs/ with installation, variables, methodology, connectors, permissions, reports, API, privacy, troubleshooting, upgrades, backups and uninstall. Add a JSON schema, OpenAPI, reference tests and a metric versioning procedure.
- CI that rebuilds the demo and the guide, checks links, validates the example and runs the documented installation in a clean environment. Keep private configuration, internal reports, customer data and credentials out of public artifacts.

### Future team installation

Proposal for the agent to implement and test. These commands require the future repository and the server manifests. Replace the version with a verified value before enabling the copy button in the official guide.

```sh
git clone --branch <stable-version> https://github.com/Xipher-Labs/yamazumi.git yamazumi
cd yamazumi
cp .env.example .env
# Configure the local environment before starting.
docker compose up -d
docker compose ps
```

Document the actual port, the local URL, a health check, first sign-in, workspace creation and how to load the sample. Include how to read migration errors, permission errors and missing events. Test shutdown with `docker compose down` and document which volumes persist. Separately verify an upgrade that keeps the data.

### Proposed server variables

Generate .env.example and the site table from the same schema. Validate types at startup and explain each error without showing confidential values. None of these variables turns on services in the prototype.

| Variable | Default or example | Condition |
|---|---|---|
| YZ_MODE | demo | demo or team. Reject mixing real and synthetic data. |
| YZ_TIMEZONE | UTC | IANA zone of the workspace, for example America/New_York. |
| YZ_SCHEDULES | week,fortnight,month,quarter,year | List of enabled frequencies. split-week is optional. |
| YZ_REPORT_TIME | 09:00 | Local time on the day after the cutoff. |
| YZ_RETENTION_DAYS | 30 | Positive integer. Delivery observation window. |
| YZ_REPOS | example/core,example/web | Required when per-repository ingestion is enabled. |
| YZ_SOURCES | github,actions,otel | Authorized sources in team mode. Add codex,claude,devlake as each adapter is enabled. |
| YZ_DATABASE_URL_FILE | private path | Required in team mode. File with the database target. |
| YZ_GITHUB_AUTH_FILE | private path | Only with GitHub or Actions. Authorization managed on the server. |

Conditional extensions. Define YZ_OTLP_ENDPOINT for telemetry, YZ_DEVLAKE_URL for historical data and YZ_GRAFANA_URL to link the Grafana view. For local usage exports, propose YZ_CODEX_USAGE_DIR and YZ_CLAUDE_USAGE_DIR with the schema that is actually validated. Document per-provider credentials through private server references. Keep them out of the client. If per-workspace settings can be saved, explain how they take precedence over the environment defaults.

## 4. Connections and traceability

| Proposed service | What to request or show | Integration rule |
|---|---|---|
| GitHub | PRs, repository, review, status, dates and commits | Identify changes by workspace, repository and stable id. |
| GitHub Actions | Wait, run, retries and result | Correlate runs with the commit and the PR. Separate queue time from compute time. |
| Codex and Claude Code | Usage, model, tokens, cost and session when available | Confirm the mechanism each provider supports. Record the rate and provenance. |
| OpenTelemetry | Traces for operation, coordination and verification | Use correlation ids. Do not capture code or prompts by default. |
| Apache DevLake | Delivery cycle history | Reconcile events that overlap with GitHub and Actions before adding them up. |
| Grafana | Optional view over aggregated metrics | Use it as a visual destination. Do not re-ingest spend already calculated. |

Design a first historical sync with progress, and a per-source cursor for later syncs. Reconcile late and repeated events by id. A spend event can arrive from the provider and from a trace. Count it once. Show unattributed spend and coverage percentage separately. Do not fill unknown costs with zero.

As an initial convention, assign the change to the day it was merged, or closed without merging, in the team's time zone. Keep the spend of open PRs in work in progress until they are resolved. Propose a testable rule for reverts and partial changes before closing the yield. If evidence that a change is still kept is missing, keep the status pending. Document decisions and exceptions.

## 5. Minimum contract and reproducible calculations

The demo accepts a JSON list or plain UTF-8 CSV with these columns. Amounts in USD, decimal point and up to six decimals. Local date. One row per change, with a unique repo and id pair. Integer tokens; non-negative durations and costs.

```csv
id,date,repo,direct_usd,coordination_usd,tokens,minutes,status
pr-1,2025-10-02,core,5,1,22000,40,kept
pr-2,2025-10-03,core,3,1,18000,20,discarded
```

`status` can be `kept`, `discarded` or `pending`. For the real service, add the workspace, observation date, provenance, coverage and rule version. The proposed duration runs from opening to resolution. Show CI times in the breakdown.

A server can inject real rows into the standalone dashboard by defining `window.yzSource = { rows, asOf, demo }` before the dashboard script runs. `rows` uses the keys above, `asOf` is the cutoff date (YYYY-MM-DD) and `demo: true` labels the data as simulated.

| Metric | Report key | Calculation |
|---|---|---|
| Spend | costUSD | Sum of direct cost and coordination for every change in the cohort, including discarded ones. |
| Intensity | intensityUSD | Direct spend divided by changes produced. |
| Overhead | overhead | Total spend divided by direct spend. Expressed as a multiplier. |
| Yield | yield | Changes kept at the end of observation divided by changes produced. |
| Latency | medianMin | Median of the individual resolution minutes. |
| Throughput | kept | Changes kept in the period. When comparing periods of different length, also show the rate per day. |
| Cost per delivered change | costPerChangeUSD | Total spend divided by kept changes. Equal to overhead × intensity ÷ yield when the denominators are defined. |

The report also returns `produced`, `discarded`, `pending`, `tokens`, `asOf` and `state` (`No data`, `In progress`, `Under observation` or `Closed`).

Calculate at full precision and round on display. Aggregate from the individual records. Do not average percentages, medians or weekly unit costs. A zero denominator leaves the ratio undefined. If there are pending changes, hold back the yield and the cost per delivery. Show totals, observation progress and the estimated closing date. With zero deliveries and a complete observation, show "No deliveries". Distinguish "No data" from confirmed zero spend.

## 6. Schedule and automatic generation

| Frequency | Local cutoff | Chart grouping |
|---|---|---|
| week | Monday to Sunday | Day |
| fortnight | Consecutive 14-day blocks from Monday 2026-01-05, with a configurable anchor in production | Day |
| split-week | Monday to Wednesday and Thursday to Sunday | Day |
| month | Calendar month | Day |
| quarter | January, April, July and October as starts | Seven-day blocks from the start, last one partial if needed |
| year | January to December | Month |

1. Convert local boundaries to intervals with an inclusive start and exclusive end. Keep the cutoff instant. When the frequency changes, preserve the chosen date.
2. On the day after the cutoff, generate a preliminary report at the configured time. Show produced, tokens, costs, coverage and pending. The team can work with that information while the observation window runs.
3. Recalculate when late data arrives and when the window expires. Store a versioned, traceable close. Avoid duplicates on retries by keying on workspace, scope, frequency, start and version.
4. Compare only equivalent closed periods with a positive previous baseline. "Last closed period" must lead to the last complete period for the active filter.
5. Generate HTML, CSV and PDF from the same snapshot. The first delivery is viewed on the site. Enable external notifications only if recipients and permissions are configured.

Suggested per-workspace API under `/api/v1/workspaces/{id}`. Keep connection reads, scheduling, report queries and exports separate. The report response must contain range, cutoff, version, coverage, state, totals, time series and a reference to the previous period. Check access on every operation.

## 7. Design and quality control

- Use brand manual v3.1, pages 23 to 26. Ivory background #FAF9F4, ink #151B46, accent #ED4824 and secondary text #535974. Shippori Mincho for headings and figures, M PLUS 1p for controls. Keep monospace for technical examples.
- The home page mountain turns into blocks automatically when the site opens, with no click or hover. The vermilion block moves to the longest stage. Keep the landscape out of the reports, their settings and the exports. Chart spend with flat bars from zero and highlight the maximum in vermilion.
- Entrance of 1.35 s, pause of 850 ms and automatic transformation of 1.15 s, once per load. With reduced motion, show the final chart directly. Use an 880 ms series draw and a 420 ms side panel. Respect reduced motion and keep the logo still. Provide a table, keyboard support, visible focus and equivalent text.
- Test direct navigation to each page, going back, touch controls, printing, contrast, keyboard and widths of 360, 768 and 1440 px in real browsers. Check calendars across leap years, partial months and time zone changes.
- Two-row October 2025 fixture: expect USD 10.00 per delivery, 50% yield, 40,000 tokens, a 30-minute median and one delivery. October 2026 demo: expect 143 produced, 116 kept, USD 806.01 total and USD 6.95 per delivery. `web/test-ui.cjs` asserts both.
- Before announcing the public release, ask someone else to get from the home page to their first report, starting from a clean clone and using only the published documentation. Record the URL of the tested version and remove the proposal notices only from verified features.
