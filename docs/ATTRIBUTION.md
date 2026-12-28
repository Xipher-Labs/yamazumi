# Token attribution: from agent sessions to changes

Status: v0 draft. Every rule here is a measurement decision; the report states which
rule attributed each token, so coverage and confidence are visible, not hidden.

## Units

- **Call**: one model response. The smallest unit with token counts.
- **Session**: one agent conversation (Claude Code session, Codex rollout, Hermes session…).
  Sub-agent transcripts belong to their parent session but keep their own `agent_id`.
- **Change**: one pull request. The server (GitHub) is the source of truth for whether it
  merged, when, and what it touched. Sessions only provide evidence.
- **Outcome**: a change that reached production and was not reverted or fixed within the
  durability window (default 14 days).

## Counting rules (per tool)

| Tool | Source | Rule |
|---|---|---|
| Claude Code | `projects/**/<session>.jsonl`, `**/subagents/*.jsonl` | Dedupe by `message.id` (one response is written as several lines); keep the max of each counter. Skip `<synthetic>` model lines. |
| Codex CLI | `sessions/YYYY/MM/DD/rollout-*.jsonl` | Usage = delta of cumulative `total_token_usage`; first event uses `last_token_usage` (forks start from the parent's total). `input_tokens` includes cached input; store uncached = input − cached. |
| Codex CLI, logs gone | `state_<n>.sqlite` → `threads` | One row per thread whose rollout files were cleaned up: `tokens_used` (= input + cached input + output; matches per-call sums within 0.1%) split by the same model's measured mix on threads that kept their logs. Branch, cwd and model from the thread. `source = 'codex-state'`: monthly totals are close, a single change's cost is an estimate. A checkout named after its PR (`rv-4473-r1`, `pr-812`) with no branch is session evidence for that PR (`cwd-pr`, weight of a PR link). |
| Hermes / DeepSeek | `state.db` → `sessions` | Session-level totals only (no per-call split). |
| Grok CLI | `~/.grok/sessions/*/summary.json` | Records branch and commit, but no token counts locally → reported as *unmeasured*. |
| Devin, cloud agents | none locally | *Unmeasured* until an export/API adapter exists. |

## Attribution ladder (first rule that matches wins, per call)

1. **Branch** (strong): the call's recorded `gitBranch` equals a PR's `headRefName` in the
   same repository and the call happened before that PR closed (+1 h for housekeeping such
   as status sync and handoff).
2. **Orchestrator dispatch** (strong): the orchestrator recorded that this session was the
   worker for a task, and the call falls inside that dispatch's time window. The task text
   names the PR (or an issue that a PR declares as its primary issue). Issue keys are `#N`
   and the config value `issue_pattern` (default `[A-Z][A-Z0-9]+-\d+`, for example `ENG-42`).
   Adapter: Orca (`collectors/orca.ts`, read-only).
3. **Worktree** (strong): the call's `cwd` was seen by another call with a known branch
   (a worktree maps to one branch at a time) -> apply rule 1 to that branch.
4. **Session** (medium): one PR holds >= 50% of the session's evidence (`pr-link` events,
   PR mentions in tool calls, branches it worked on) -> the session's remaining calls go there.
5. **Coordination** (overhead): sessions the orchestrator knows only as coordinators, and
   sessions whose evidence is spread over many PRs. Not charged to a single change.
6. **Unattributed**: everything else, reported as a bucket, never dropped.

### Validation against orchestrator truth (reference codebase, one week)

Calls with an orchestrator dispatch (rule 2) were used to score the weaker rules on the same
calls:

| Rule | Tool | Calls | Agrees with dispatch |
|---|---|---|---|
| Worktree | Claude Code | 61 | 84% |
| Session | Claude Code | 550 | 59% |
| Session | Codex | 2,504 | 93% |

Session attribution is reliable for Codex and weak for Claude Code (long Claude sessions touch
several PRs), so Claude session-attributed spend should be read as approximate.

Base branches (`main`, `staging`, `HEAD`, detached) never attribute by rule 1.

### Orchestrator sessions

A session whose evidence spans 30 or more PRs, with no PR holding half of it, is an
orchestrator: it dispatches, merges and polls for a whole campaign. When it stands in a PR's
worktree it is still orchestrating, so its calls are coordination even with branch evidence
(orchestrator dispatch records still win). In the reference codebase, four such sessions had charged
about 38M output tokens to 97 PRs by branch; one PR showed USD 994 that was really 19 hours of
campaign orchestration. Serial workers (one PR after another) switch branches about once per
branch; orchestrators switch hundreds of times, so they are easy to tell apart.

### Commit trailer: `Agent-Session`

The most reliable link between a session and a change is the session writing it down. Add a
trailer to the commits an agent makes:

```
Agent-Session: claude-code/2f1c9a7e-...      # or just the session id
```

Yamazumi reads trailers from each PR's commits and gives that session-to-PR link the highest
session weight. A session with no branch evidence (for example, one working from the main
checkout) is then charged to the right PR instead of becoming overhead. Most agents can be
asked to add the trailer in their project instructions.

### Work after a PR closed

Agents often keep working on a branch after its PR merged or closed. That work did not go into
the change, so it is never charged to it. Calls on the branch of an already-closed PR, with no
newer PR on that branch, become unattributed with the note `after-close` (unless the session is
a coordinator, in which case they are coordination). In the reference codebase, a 24-hour grace had
been charging 16.7% of branch- and worktree-attributed output tokens to PRs that were already
closed.

### Promotions are not changes

A PR whose head is a branch other PRs target (for example `staging` into `main`), or a
`release/*` branch, moves changes that were already counted. `export:changes` and `breakdown`
leave such PRs out.

## Direct vs fully-loaded cost

- **Direct tokens of a change** = calls attributed by rules 1–4.
- **Overhead pool** = coordination + unattributed calls in the same period and repo.
- **Fully-loaded tokens** = direct + overhead allocated pro rata to direct tokens of the
  changes active in the same day. This is activity-based costing: it keeps the total
  conserved (Σ fully-loaded = Σ all tokens), so cost per outcome is never understated.

## Cost

Tokens are the primary unit. Dollars are reported two ways and always labelled:

- **API-equivalent $**: measured tokens × published list price per model (config file).
- **Cash $**: subscription fees amortised over the tokens consumed in the period.

Subscriptions make API-equivalent cost an *opportunity* cost, not a bill.

## Known blind spots (v0)

- Claude Code does not write every billed call to transcripts (some advisor calls, partial
  sub-agent usage). Measured tokens are a lower bound.
- Codex rollouts rarely carry a branch; attribution depends on worktree reuse and mentions.
- Deleted local logs cannot be recovered, except Codex threads still listed in Codex's state
  database (see above). The measurable window starts at the oldest surviving record per tool;
  `yamazumi months` shows each month's coverage (merged changes with any attributed spend).
- Claude Code deletes transcripts after `cleanupPeriodDays` (30 by default). Raise it in
  `~/.claude/settings.json` and keep collecting daily (`yamazumi agent install` or agentsview),
  so history survives.

## Checks

`yamazumi check --repo owner/name` runs after every `attribute` (and on the hub after each
recompute). It exits with status 2 when an invariant fails, so it can gate a pipeline.

Invariants (must always hold):
- every call has exactly one attribution;
- the coordination shares of each session sum to 1;
- branch and worktree charges fall inside the PR's window (created − 7 days to closed + 1 hour);
- only sessions that worked in the repository charge its PRs (directory, PR branch, dispatch or
  commit trailer). A PR number mentioned while working on another project never counts;
- orchestrator sessions never charge a PR directly;
- work done after a PR closed is never charged to that PR.

Anomalies (inspect with `yamazumi explain --pr N`; not necessarily wrong):
- sessions that bounce between branches and still charge a PR directly;
- marathon sessions, active far longer than the PR they charge;
- direct cost above 10 × the tier median and above USD 100 (promotion PRs excluded);
- PRs charged by sessions linked to the repository only through a branch name.

Each rule here was added after a real case in the reference codebase (one production
repository with about 2,000 merged agent PRs a month; figures are aggregates):
- a campaign orchestrator charged USD 994 of orchestration to one PR;
- a session working on another project charged USD 1,285 to a documentation PR, because it
  mentioned the same PR numbers;
- Orca dispatch records kept charging PRs after they closed.

### Observation boundaries and agentsview

The auto collector prefers the local [agentsview](https://github.com/kenn-io/agentsview) archive.
Refreshing it preserves an existing session `repo_url`. agentsview itself does not write
that remote: identity comes from another collector (for example Codex) or stays empty.

A GitHub remote that names a different `owner/name` blocks direct and coordination charges
for that session. Spend stays in the unattributed bucket with note `foreign-repo`. A
session with no remote can still match a same-named branch; that match is heuristic.
`yamazumi check` flags pull requests charged only through a branch name.

Coordination shares still use the session's current pull-request evidence. A `pr-link` or
`cwd-pr` counts 10; a mention counts by hits. Evidence for another repository is ignored.
`--as-of` cuts which coordination calls are priced; it does not rebuild historical
allocation weights. Commit trailers classify a session; they are not yet a separate
coordination weight.

agentsview collection is covered with a synthetic archive that includes extra session
columns, Claude sub-agents, per-message usage, session-level `usage_events` and tool-call
PR mentions. The collector still stores usage metadata only.

Use `export:changes --as-of 2026-01-03T12:00:00Z` to bound resolutions, reversions
and token calls by event time. The cohort end (`--to`) is exclusive. Omit `--as-of`
for retrospective outcomes. Current titles, links and allocation weights still apply.
Use a dated ledger snapshot for exact historical replay.
