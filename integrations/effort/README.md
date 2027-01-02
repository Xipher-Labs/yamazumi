# Import deployment and timer exports locally

Run from the source checkout with Node 22.18 or later.

```sh
node integrations/effort/import.mjs integrations/effort/export.example.json cohort.json
node src/cli.ts effort cohort.json
node src/cli.ts effort cohort.json --self person-1
```

Use a private working directory for real inputs and outputs. The example
contains only synthetic data. Replace the fields as follows.

- Supply one repository and the latest GitHub deployment_status webhook
  payload per referenced deployment in deploymentEvents. Select only the
  intended production environment. The adapter requires production, success
  and matching repository. It rejects duplicate or missing deployment events.
- Map a stable tracker key from Linear, Jira or GitHub to the owning team,
  deploymentId and an independent acceptance reference plus full deployed SHA.
  Confirm the deployment actually includes the task. Mark reversals explicitly.
  An approval to merge does not establish acceptance in production.
- Use completed Clockify entries with timeInterval.start and timeInterval.end
  or Toggl Track entries with start and stop. Timestamps require a zone.
  Map each provider entry ID in links to a task and a stable person alias.
  Use one alias per person across providers. Do not use names or email addresses.
- Include all attempts. Reconcile the roster and time records before asserting
  timeComplete. An absent record cannot establish zero time.
- Use trusted exports. No webhooks are received or authenticated here. Keep
  provider connections and raw payloads outside Yamazumi. The output omits
  descriptions and provider account IDs. It remains sensitive.

For an enterprise rollout, restrict input access to the data steward. Issue
personal reports to each contributor through an authenticated channel. Do not
give employees the raw team export to use the personal filter. Publish only
approved team aggregates. Keep a fixed cohort, avoid overlapping slices that
reveal an individual by subtraction and define retention before collection.
