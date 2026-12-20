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

## When a self-hosted fleet is saturated

Busy runners ÷ registered runners understates saturation when runner processes share a
host. Better signals, from the reference codebase:

- runner wait P90 above 5 minutes for two days or more;
- typical jobs running 1.4× slower than their uncontended baseline;
- host CPU above 80–85% (needs the host's metrics, not GitHub's; not collected yet).

## Before / after a change

`compare --cut <ISO time> [--span-hours 24]` puts the same-length windows on each side of a
change (a CI fix, a queue policy) side by side: merge-group minutes, failed and cancelled
groups, PRs merged per hour, queue yield, manual removals, runner wait and runner hours per
merged PR. Throughput is shown per clock hour and per hour with at least one PR in the
queue. `--cut-after-prs 1,2,3` sets the cut at the last merge of a list of PRs and refuses
while any is unmerged. Short windows are noisy, and a window can merge PRs that entered the queue
before it, so yield can exceed 1. Compare at least a week on each side before concluding.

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
