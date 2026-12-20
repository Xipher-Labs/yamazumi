import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { alertText, evaluate, sendWebhook } from "../src/alerts.ts";

test("rules fire above and below their thresholds and skip missing metrics", () => {
  const found = evaluate({ ci_failed_share: 0.35, queue_yield: 0.5, not_merged_share: 0.1 },
    [{ metric: "ci_failed_share", above: 0.2 }, { metric: "queue_yield", below: 0.6 }, { metric: "not_merged_share", above: 0.3 }, { metric: "p90_cost_per_change_usd", above: 10 }]);
  assert.deepEqual(found.map((a) => a.metric), ["ci_failed_share", "queue_yield"]);
  assert.match(alertText("acme/app", "2026-01-01", "2026-01-08", found), /CI runs that failed: 35\.0% \(above 20\.0%\)/);
});

test("the webhook receives a Slack-compatible text payload", async () => {
  let body = "";
  const server = createServer((req, res) => { req.on("data", (c) => (body += c)); req.on("end", () => res.end("ok")); }).listen(0);
  const port = (server.address() as any).port;
  await sendWebhook(`http://127.0.0.1:${port}/hook`, "hello");
  server.close();
  assert.deepEqual(JSON.parse(body), { text: "hello" });
});
