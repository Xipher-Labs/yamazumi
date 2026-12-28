import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { buildDemo, DEMO_REPO } from "../src/demo.ts";
import { exploreData, exploreHtml } from "../src/explore-html.ts";
import { fleetSavings } from "../src/ci-savings.ts";
import { monthRows } from "../src/months.ts";
import { exportChanges } from "../src/export-changes.ts";
import { panelSvg, timeline, TIMELINE_METRICS, weeksOfMonth } from "../src/timeline.ts";
import { serveLocalUi } from "../src/ui.ts";

const PRICES = new URL("../config/prices.json", import.meta.url).pathname;
const db = openDb(":memory:");
buildDemo(db, { weeks: 12, end: "2026-03-20" });
const months = timeline(db, DEMO_REPO, PRICES, { until: "2026-03-20" });

test("weeks run Monday to Sunday and are cut at month borders", () => {
  for (const m of ["2026-02", "2026-03", "2024-02", "2025-12"]) {
    const w = weeksOfMonth(m);
    assert.equal(w[0].from, m + "-01");
    w.slice(1).forEach((x, i) => { assert.equal(x.from, w[i].end); assert.equal(new Date(x.from).getUTCDay(), 1); });
    assert.equal(w.at(-1)!.end.slice(8), "01");
  }
});

test("the weeks of a month add up to it, and months match the month table", () => {
  const rows = monthRows(db, DEMO_REPO, PRICES, months.map((m) => m.label), { until: "2026-03-20" });
  assert.ok(months.length >= 2);
  months.forEach((m, i) => {
    assert.equal(m.weeks.reduce((a, w) => a + w.merged, 0), m.merged);
    assert.equal(m.merged, rows[i].merged);
    assert.equal(m.values.p90Usd, rows[i].p90Usd);
  });
});

test("a period ends before its end day", () => {
  const days = exportChanges(db, DEMO_REPO, PRICES, {}).map((c) => c.date).sort(), end = days[days.length >> 1];
  assert.ok(exportChanges(db, DEMO_REPO, PRICES, { to: end }).every((c) => c.date < end));
});

test("missing data is drawn as missing, and a broken rule is marked", () => {
  const m = TIMELINE_METRICS[0], hole = structuredClone(months);
  hole[0].weeks[0].values[m.key] = null;
  assert.match(panelSvg(m, hole), />–</);
  assert.ok(!panelSvg(m, months).includes("#ED4824"));
  assert.match(panelSvg(m, months, { rule: { below: 1e6 } }), /fill="#ED4824"/);
});

test("the interactive report is self-contained, escapes titles and can be anonymous", () => {
  db.prepare("UPDATE prs SET title='</script><b>x' WHERE number=(SELECT max(number) FROM prs WHERE merged_at IS NOT NULL AND merged_at < '2026-03-19')").run();
  const d = exploreData(db, DEMO_REPO, PRICES, { until: "2026-03-20" }), html = exploreHtml(d);
  assert.ok(!html.includes("</script><b>x"));
  assert.ok(!/(src|href)="https?:|@import|url\(http/.test(html.replace(/<a href="https:\/\/github[^>]*>/g, "")));
  new Function(html.match(/const panelSvg=([\s\S]*?);<\/script>/)![1].replace(/^/, "return ")); // valid JavaScript once types are stripped
  const anon = JSON.stringify(exploreData(db, DEMO_REPO, PRICES, { until: "2026-03-20", anonymous: true }));
  assert.ok(!anon.includes("checkout"));
  assert.ok(!/"(n|title|why|area|executor)":/.test(anon.slice(anon.indexOf('"changes"'))));
});

test("the local server serves the explorer, caches it and opens an event stream", async () => {
  let version = 1, builds = 0;
  const s = serveLocalUi(() => [], "127.0.0.1", 0, undefined, undefined, { data: () => { builds++; return exploreData(db, DEMO_REPO, PRICES, { until: "2026-03-20", live: true }); }, html: exploreHtml, version: () => version });
  await new Promise((r) => s.once("listening", r));
  const base = `http://127.0.0.1:${(s.address() as any).port}`;
  assert.match(await (await fetch(base + "/explore")).text(), /yzExplore/);
  assert.equal((await (await fetch(base + "/explore.json")).json() as any).live, true);
  assert.equal(builds, 1);
  version = 2; await (await fetch(base + "/explore.json")).text();
  assert.equal(builds, 2);
  const ctl = new AbortController(), ev = await fetch(base + "/events", { signal: ctl.signal });
  assert.equal(ev.headers.get("content-type"), "text/event-stream");
  ctl.abort(); s.closeAllConnections(); s.close();
});

test("the interactive report carries every priced CI host", () => {
  const savings = {
    hosts: [
      { match: "ci-host-1", from: "2026-01-01", vcpus: 8, usd_month: 200 },
      { match: "ci-host-10", from: "2026-01-01", vcpus: 8, usd_month: 200 },
    ],
    classes: [
      { name: "heavy", pattern: "^ci-host-1", kind: "self-hosted" as const, vcpus: 4 },
      { name: "heavy-10", pattern: "^ci-host-10", kind: "self-hosted" as const, vcpus: 4 },
    ],
  };
  const local = openDb(":memory:");
  buildDemo(local, { weeks: 4, end: "2026-03-20" });
  local.exec("UPDATE ci_jobs SET runner_name='ci-host-1-h1', hosted=0 WHERE job_id % 2 = 0");
  local.exec("UPDATE ci_jobs SET runner_name='ci-host-10-h1', hosted=0 WHERE job_id % 2 = 1");
  const d = exploreData(local, DEMO_REPO, PRICES, { until: "2026-03-20", savings });
  assert.ok(d.savingsHosts.length >= 1);
  assert.deepEqual(d.savingsHosts.map((s) => s.host).sort(), fleetSavings(local, DEMO_REPO, d.months[0].from, d.months.at(-1)!.to, savings).filter((r) => r.result).map((r) => r.host).sort());
  const html = exploreHtml(d);
  assert.match(html, /id="svhost"/);
  local.close();
});
