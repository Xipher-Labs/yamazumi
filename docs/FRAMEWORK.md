# Yamazumi — a measurement framework for agentic software delivery

> A *yamazumi* chart is the lean tool that stacks the work content of each process step to
> show where time and effort pile up. This framework does the same for changes built by
> agents: it stacks tokens, waits and rework per change. Status: v0 draft for internal review.

**Thesis.** When implementation becomes cheap, delivery is limited by how much change a
system can verify, integrate and keep. Yamazumi measures that system, not the agents: what a
change costs, how much of the attempted work survives, where time is lost waiting, and how
much spend is not tied to any change.

Yamazumi complements DORA. DORA's metrics (lead time, deployment frequency, change fail rate,
recovery time, rework) stay valid; Yamazumi adds the economics and verification layer that
appears when agents produce most of the changes.

## Units

| Unit | Definition | Source of truth |
|---|---|---|
| Call | One model response with token counts | Agent logs |
| Session | One agent conversation; sub-agents fold into their parent | Agent logs |
| Attempt | A pull request opened | Git host |
| Change | A pull request merged | Git host |
| Outcome | A change in production, not reverted or fixed within the durability window (14 d) | Git host + deploys |

Agents provide *evidence*; the git host decides what shipped.

## The five dimensions

| | Dimension | Question | Headline metric |
|---|---|---|---|
| **P** | Pass-through yield | How much attempted work survives? | Outcomes / attempts |
| **I** | Intensity | What does one attempt consume? | Direct tokens (and $) per attempt |
| **L** | Latency | Where does time go between intent and production? | Lead time P50/P90, split into work vs. wait segments |
| **O** | Overhead | How much spend and attention is not charged to any change? | Total tokens / direct tokens; human interventions per change |
| **T** | Throughput | How many verified outcomes per week? | Outcomes / week |

## Identities (composite metrics that decompose)

Composite metrics are products of base ratios, so a change in the composite can always be
traced to the factor that moved (DuPont analysis).

**Cost per outcome**

```
tokens / outcome = (total / direct) × (direct / attempts) ÷ (outcomes / attempts)
                 =     Overhead     ×       Intensity      ÷        Yield
```

Yield can be split further: `Yield = (changes / attempts) × (outcomes / changes)` =
merge rate × durability.

**Throughput**

```
outcomes / week = attempts / week × Yield
```

**Flow (Little's law)**

```
WIP (open attempts) = Throughput × Lead time
Lead time = Touch time ÷ Flow efficiency
```

Flow efficiency = time something is being worked on / total elapsed time. Low flow
efficiency with high WIP means the constraint is verification or integration capacity, not
agent capacity.

## Base metrics (v0 set)

| Dim | Metric | Formula | Status in v0 |
|---|---|---|---|
| P | Merge rate | merged / opened | measured |
| P | Durability | 1 − (reverted + fixed within 14 d) / merged | planned |
| P | Unmerged spend share | tokens on closed-unmerged / attributed tokens | measured |
| I | Tokens per change (P50/P90) | by tool, model, role, tier | measured |
| I | Verification share | review tokens / implementation tokens | partial (Codex ≈ reviews) |
| I | Review rounds per change | distinct `codex-review-round-k` per PR | measured |
| L | Lead time | intent (claim) → merge → production | planned |
| L | Wait segments | waiting CI / review / queue / promotion | planned |
| O | Overhead multiplier | total / direct tokens | measured |
| O | Attribution coverage | attributed tokens / measured tokens | measured |
| O | Measurement coverage | tools measured / tools used | measured (qualitative) |
| O | Human interventions | human-authored turns per change | planned |
| T | Changes / week, outcomes / week | | measured / planned |

## Measurement integrity rules

1. **Count each model response once.** Transcript lines are not calls.
2. **The server decides what shipped.** Session evidence attributes; it does not certify.
3. **Never drop unattributed spend.** It is a bucket in the report and part of Overhead.
4. **Label every number**: measured, estimated, or unmeasured. Tools without local logs are
   reported as unmeasured, not as zero.
5. **Tokens first, dollars second.** Dollars are API-equivalent (list price) or cash
   (subscriptions amortised), and always say which.
6. **Percentiles, not means**, for anything per change.
