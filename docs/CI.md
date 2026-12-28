# CI time and cost

Agents don't only spend tokens. Every push they make starts CI, and a merge queue that
fails or is emptied by hand runs it again. Yamazumi measures that side next to token cost.

## What gets collected

| Source | Command | What it gives |
|---|---|---|
| GitHub Actions runs | `collect:ci` | Every workflow run: event, PR, conclusion, attempt, timestamps |
| GitHub Actions jobs | `collect:ci` | Runner, labels and queued/started/completed times, for 1 run in N (`--ci-job-sample`, default 10) |
| GitHub billing API | `collect:billing` | Billed Actions minutes and storage, Copilot AI credits, seats. Needs a token that can read the organization's billing |

Jobs are sampled because GitHub returns them one run per request. A repository with
2,000 runs a day would otherwise spend a whole hourly quota on job lists. The run ID
picks the sample, so it is deterministic and the same runs are sampled on every machine.

The collector stops before the token's remaining quota drops under `--reserve`
(default 1,500 requests), so a token shared with people and agents keeps room for them.
Run it again later and it continues where it stopped.

Apache DevLake can collect the same runs and jobs, but its job collector asks for the
jobs of every run in the history. On a busy repository with a shared token, that takes
days. Yamazumi keeps DevLake for pull requests, reviews and commits, and exports its own
CI tables to DevLake (`yz_ci_runs`, `yz_ci_jobs`, `yz_billing`, view `yz_ci_week`).

## Metrics

| Metric | Definition |
|---|---|
| Failed, cancelled, re-run share | Runs by conclusion; re-run means `attempt > 1` |
| Merge-queue runs (failed) | Runs with `event = merge_group` |
| Runner hours | Sum of job `completed - started` over sampled runs, multiplied by runs ÷ sampled runs |
| Runner hours per merged PR | Runner hours of the week ÷ PRs merged that week |
| Runner time failed/cancelled | Share of runner hours spent in jobs that failed or were cancelled |
| Wait for a runner | Job `started - created`, P50/P90/P99, and share over 5 minutes |
| Fleet cost per merged PR | Each day gets its share of the monthly price of the fleet period that covers it (`usd_month` × 12 ÷ 365), divided by the PRs merged on those days. Self-hosted runners cost the same busy or idle, so this is a fixed cost spread over output |
| Runner wait P90 per week | Self-hosted job `started - created`. Runner count is not capacity: many runner processes can share one host, so saturation shows as wait and slower jobs, not as busy runners ÷ registered runners |

GitHub-hosted minutes are billed by GitHub and come from the billing API as billed. A
runner counts as self-hosted when its job carries the `self-hosted` label.

## Self-hosted sizing (`ci-capacity`)

How many runners and vCPUs a host has, how many the jobs keep busy, and what a busy runner-hour
costs. A runner process is not a unit of capacity: 50 runner processes on one machine can all be
free while its CPU is full. So two ratios are reported side by side:

- **runner occupancy**: busy runners ÷ runners on the host (enough slots?);
- **CPU demand**: busy runners × the average vCPUs of the classes that host ran ÷ the host's
  vCPUs (enough machine?).

Busy runners come from **runner snapshots**: `GET /repos/{repo}/actions/runners` (name, online,
busy), one request per snapshot, taken on every `collect`, every minute while `yamazumi up` is
open, or with `yamazumi watch:runners --every 60`. With at least 30 snapshots in the window,
P50, P95 and peak are exact. Without them only the **mean** is reported, from sampled jobs
(runner minutes ÷ the host's active minutes): percentiles cannot be read from sampled jobs,
because one sampled run of 15 parallel jobs stands for ten runs.

Hosts are grouped from runner names: the pool is the name without its trailing index
(`ci-host-1-m7` → `ci-host-1-m`), and pools that share a stem are one host
(`ci-host-1`). Declare hosts in `ci-fleet.json` to override this and to add what GitHub
does not know:

```json
"hosts": [{ "match": "ci-host-1", "runners": 50, "vcpus": 32, "usd_month": 250 }]
```

`vcpus` enables CPU demand; `usd_month` enables cost per busy runner-hour and per CPU-hour. With
a single self-hosted host, the fleet period's price and vCPUs apply to it. "Need" is the runners
and vCPUs that keep P95 at 80% load (snapshots only). Jobs queued for a self-hosted label that no
runner ever picked up are listed separately: they are the clearest sign of missing slots.

## When a self-hosted fleet is saturated

Busy runners ÷ registered runners understates saturation when runner processes share a
host. Better signals, from the reference codebase:

- runner wait P90 above 5 minutes for two days or more;
- typical jobs running 1.4× slower than their uncontended baseline;
- host CPU above 80–85% (needs the host's metrics, not GitHub's; not collected yet);
- `ci-capacity`: CPU demand at P95 above the host's vCPUs, or occupancy at P95 above 80%.

## Before / after a change

`compare --cut <ISO time> [--span-hours 24] [--base main]` puts the same-length windows on each side of a
change (a CI fix, a queue policy) side by side: merge-group minutes, failed and cancelled
groups, PRs merged per hour, queue yield, manual removals, runner wait and runner hours per
merged PR. Merged-PR counts use `--base`, else `base` in `~/.config/yamazumi/config.json`,
else the most common pull-request `base_ref` in the ledger. Throughput is shown per clock hour and per hour with at least one PR in the
queue. `--cut-after-prs 1,2,3` sets the cut at the last merge of a list of PRs and refuses
while any is unmerged. Short windows are noisy, and a window can merge PRs that entered the queue
before it, so yield can exceed 1. Compare at least a week on each side before concluding.

## CI cost model

`yamazumi ci-cost` reports time and money for CI by week, runner class and workflow. The
same model feeds the report's "CI cost" page, the MCP `ci_cost` tool, the data-room
`metrics.json`, and the CI cost of each PR.

| Measure | Definition |
|---|---|
| Wall-clock hours | Run start to finish, including waits between jobs |
| Runner hours | Sum of job durations on runners |
| CPU hours | Runner hours × the runner class's vCPUs |
| GitHub-hosted USD | Each job rounded up to a whole minute × the class's per-minute list price, as GitHub bills it |
| Self-hosted USD | The fleet's daily cost spread over that day's CPU minutes. If the fleet's total vCPUs are declared, CPU minutes are priced at capacity, and the rest is reported as idle capacity with CPU utilization |
| Failed / cancelled USD | Cost of runs that ended failed or cancelled |

Runners come in three kinds, and the model prices each one differently:

| Kind | Examples | How it is priced |
|---|---|---|
| GitHub-hosted | `ubuntu-latest`, `ubuntu-slim`, `windows-*`, `macos-*` | Started minutes × the class's list price; GitHub bills it |
| Third-party provider | Blacksmith, Depot, Namespace, Ubicloud, WarpBuild, RunsOn, Cirun | Minutes (or seconds) × price per vCPU-minute, with vCPUs read from the runner label (for example `blacksmith-4vcpu-…`, `depot-ubuntu-24.04-8`, `ubicloud-standard-4`); the vendor bills it |
| Self-hosted | your own machines | The fleet's fixed cost spread over CPU minutes |

Default third-party prices were checked on 2026-12-20 against public comparisons and vendor
pages, and sources disagree on some of them. Treat them as a starting point and declare your
contract's prices. Providers that run in your own cloud account (RunsOn, Cirun) and BuildJet,
reported shut down in 2026, have no default price: their minutes show as *unpriced*, never as
zero.

Runner classes are matched by job label or runner name; the first match wins. `match` is a
substring; `pattern` is a regular expression whose first capture group, if any, is the vCPU
count. Declare your own:

```json
{
  "periods": [{ "from": "2026-12-15", "usd_month": 250, "vcpus": 48, "note": "one bare-metal host" }],
  "classes": [
    { "match": "cap-medium", "vcpus": 4 },
    { "match": "cap-small", "vcpus": 2 },
    { "match": "ubuntu-latest", "vcpus": 2, "usd_per_minute": 0.006, "kind": "github" },
    { "pattern": "^blacksmith-(\\d+)vcpu", "kind": "provider", "provider": "Blacksmith", "usd_per_vcpu_minute": 0.002 },
    { "pattern": "runner=(\\d+)cpu", "kind": "provider", "provider": "RunsOn", "usd_per_vcpu_minute": 0.0007, "billing": "second" }
  ]
}
```

Compare the GitHub-hosted estimate with the billing API (`collect:billing`): the report
shows both. Tiny jobs on GitHub-hosted runners each cost a full minute, so many short
policy or governance jobs can cost more than their runtime suggests.

## Prices of hosted runners

`ci-savings` prices the jobs that ran on your server at GitHub and three other services, on
runners with the same vCPUs. USD per minute, Linux x64, read on 2026-12-25:

| vCPUs | GitHub | Depot | Blacksmith | Ubicloud |
|---|---|---|---|---|
| 1 | 0.002 | – | – | – |
| 2 | 0.006 | 0.006 | 0.004 | 0.002 |
| 4 | 0.012 | 0.012 | 0.008 | 0.004 |
| 8 | 0.022 | 0.024 | 0.016 | 0.008 |
| 16 | 0.042 | 0.048 | 0.032 | 0.016 |
| 32 | 0.082 | 0.096 | 0.064 | 0.030 (30 vCPUs) |
| 64 | 0.162 | 0.192 | – | – |
| Billing | whole minutes per job | by the second | per minute | per minute |

Sources: [GitHub](https://docs.github.com/en/billing/reference/actions-runner-pricing),
[Depot](https://depot.dev/docs/github-actions/runner-types),
[Blacksmith](https://www.blacksmith.sh/pricing),
[Ubicloud](https://www.ubicloud.com/docs/about/pricing). A size that a service does not sell is
priced at its next one up. Blacksmith does not publish how it rounds a job, so it is rounded up
like GitHub's. Ubicloud's prices are for premium runners, its default. Plan fees, included usage
and speed differences between processors are left out.

The data is in `config/runner-prices.json`. On the first day of each quarter,
`.github/workflows/runner-prices.yml` opens an issue to review it. To review: read each source,
correct the sizes, set `checked` to the day, update this table, and run the tests. Nothing
reads prices off the web on its own: a page that changes its layout would silently change your
numbers.

## Merge-queue health

`yamazumi queue` (and the MCP `merge_queue_health` tool) answers one question: is the queue
limited by job speed or by restarts? It reports:
- merge groups built per merge, and merges per hour;
- the share of groups with a cancelled or failed run;
- green-group duration, P50 and P90;
- the slowest merge_group workflows and jobs;
- queue removals by reason.

When a group fails or a PR is removed, GitHub rebuilds every group behind it. A queue that
builds many groups per merge gains more from fewer failures than from faster jobs or more
parallel groups. In the reference codebase, 942 groups were built for 82 merges in three days:
68% had a cancelled run and 18% a failed one.

## Fleet cost

The fleet changes over time, so its cost is a list of periods in
`~/.config/yamazumi/ci-fleet.json` (path: `--ci-fleet`). See
`config/ci-fleet.example.json`. Days outside every period show no fleet cost.

## Usage

```bash
GITHUB_TOKEN=$(gh auth token) node src/cli.ts collect:ci --repo owner/name --ci-since 2026-11-20
node src/cli.ts collect:billing --repo owner/name
node src/cli.ts report --repo owner/name --from 2026-11-20 --to 2026-12-21   # reads ~/.config/yamazumi/ci-fleet.json
node src/cli.ts export:devlake --repo owner/name
```

## Delivery to production (DORA without deployment records)

Many repositories never publish GitHub deployments; production moves when a PR lands on
the default branch. For a `staging → main` flow, the views in
`deploy/sql/yamazumi-views.sql` derive DORA-style numbers from pull requests:

| View | What it holds |
|---|---|
| `yz_prod_change` | Each production change: a promotion (head `staging` or a pinned `release/*`) or a hotfix (head `hotfix/*`) |
| `yz_pr_to_prod` | For each PR merged into staging, the first promotion that contains it |
| `yz_dora_week` | Promotions, hotfixes, staging merges, and average days from staging merge and from PR open to production |

A staging PR counts as contained in a promotion when it merged before the promotion
merged (head `staging`) or before the promotion was opened (pinned `release/*`). A hotfix
is not assumed to be a failure fix. The hotfix share is shown as-is, not as a change
failure rate.

## Cost per change by dimension

`yamazumi breakdown --by tier,executor,area,size` prints cost per change for any dimension
a pull request carries:
- `area` (labels starting with `area:`) or `label:<prefix>` for any label family;
- `priority`, `tier`, `executor`, `author`, `size`, `status`, `week`;
- `team`, from `~/.config/yamazumi/teams.json`, for example
  `{"teams": {"data": {"labels": ["area:ingestion"]}, "web": {"authors": ["alice"]}}}`.

Each row shows:
- changes, merged and discarded;
- agent USD, and the median and P90 per change;
- the share of cost backed by confident attribution (branch, dispatch, worktree);
- the share of changes with no direct spend;
- an estimate of CI USD.

The command ends with the most expensive changes and the signals that usually explain them:
coordination share, size, time open and CI runs.

### Collection integrity

Job samples include every attempt and every page (`filter=all`). Collection compares the
stored jobs with GitHub's `total_count`. A short page, a quota stop, a missing `jobs`
array, or a changing count leaves `jobs_sampled = 0`, so the next collect retries that run.
Skipped jobs count toward the total.

Archives collected before this change may have marked a run sampled after the first page
of 100 jobs. Those runs have exactly 100 stored jobs. This change does not rewrite any
database. On a **copy** of the ledger, never on a production file:

1. Back up the SQLite file.
2. Find candidate runs:

```sql
SELECT r.repo, r.run_id
FROM ci_runs r
JOIN (
  SELECT repo, run_id, count(*) n FROM ci_jobs GROUP BY 1, 2
) j ON j.repo = r.repo AND j.run_id = r.run_id
WHERE r.jobs_sampled = 1 AND j.n = 100;
```

3. Set `jobs_sampled = 0` for those runs.
4. Collect again with the same `--ci-job-sample`.

A run that truly has exactly 100 jobs is fetched again and marked sampled. Do not run
this backfill against a production ledger.

Green latency counts a merge-group SHA only when every run observed for that SHA **in
the window** is completed and every conclusion is `success`. Timed-out, failed,
cancelled and skipped groups stay out of the green percentiles. A group with a run still
in progress is omitted. Failure and cancellation shares may overlap. Runs of the same
SHA that fall in different `compare` windows are grouped inside each window.

### Interpreting estimates

CLI, MCP, the PDF and the interactive report list each configured host. A declared host
name matches a complete runner token separated by punctuation. The longest match wins,
so `ci-host-1` does not claim `ci-host-10`.

The sampling margin assumes representative runs within workflow weeks. It is missing
when a non-census stratum has fewer than two observations, including a week with no
sampled runs. Unsampled weeks cannot contribute a measured total. Compare against
`--ci-job-sample 1` periodically.

Snapshot vCPU percentiles sum busy runner sizes at each timestamp. A runner whose size
is unknown uses that host's average job vCPUs, and the verdict says the sizes were
estimated. These figures are assigned vCPUs, not measured CPU consumption.

### Measured host signals

Run `yamazumi ci-telemetry --telemetry signals.json --from 2026-01-01 --to 2026-01-08`.
The command reads a local JSON object and does not open the ledger. Each key is a
Prometheus `query_range` response. Aggregate to one series per host or instance, with
equal time steps. The summary reports the inferred step, whether samples sit on that
grid from `--from`, and how many timestamps are missing, including the start and end of
the window.

An optional live query uses the same summary:

```bash
yamazumi ci-telemetry --prometheus http://127.0.0.1:9090 --telemetry-queries queries.json \
  --from 2026-01-01T00:00:00Z --to 2026-01-08T00:00:00Z --step 60
```

`queries.json` maps each supported signal name to PromQL. The query window is aligned to
`--step`. No credentials are stored.

For `busyCores` use
`sum by(instance)(rate(node_cpu_seconds_total{mode=~"user|system|nice|irq|softirq"}[5m]))`.
For `cpuPressure` use `rate(node_pressure_cpu_waiting_seconds_total[5m])`.
Other optional keys are `ioPressure`, `memoryPressure`, `throttle`, `steal` and
`cacheHits` (ratios), `diskLatency` (seconds), `network` (bytes/s), `peakRss` (bytes),
`cpuRate` (CPU seconds/s) and `oomIncrease` (events per query window). Counters are
not summed over overlapping windows. `missing` counts invalid returned values.
The file importer needs no server credentials. The live query talks only to the
Prometheus URL you pass; it stores no credentials. Compare with `ci-capacity`
over the same range before changing runner counts.

Still open: attribution of samples to cgroups or jobs, and correlation of host pressure
with merge-queue waits. Those need job-level labels and a comparison that does not treat
correlation as cause.
