import { test } from "node:test";
import assert from "node:assert/strict";
import * as charts from "../src/charts.ts";

const { blocksSvg, calendarSvg, flowSvg, gapSvg, pathSvg, rangeSvg, shiftSvg, waffleSvg } = charts;
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const samples: Record<string, unknown[]> = {
  flowSvg: [[{ from: "Direct", to: "Merged", v: 3 }, { from: "Shared", to: "Closed", v: 1 }], {}],
  pathSvg: [[{ label: "a", x: 1, y: 9 }, { label: "b", x: 4, y: 3 }], { x: "x", y: "y" }],
  calendarSvg: [{ "2026-01-02": 3 }, "2026-01-01", "2026-02-01", { unit: "merged" }],
  waffleSvg: [[{ label: "a", v: 1, c: "#000" }, { label: "b", v: 2, c: "#111" }]],
  blocksSvg: [[{ label: "Ours", v: 10, note: "" }, { label: "Theirs", v: 25, note: "" }]],
  gapSvg: [[{ d: "2026-01-01", low: 1, high: 5 }, { d: "2026-01-02", low: 1, high: 7 }], { low: "ours", high: "theirs" }],
  rangeSvg: [[{ name: "G", rows: [{ label: "r", a: 1, b: 10 }] }]],
  shiftSvg: [[{ label: "Cost", was: 10, now: 5, better: "down", wasText: "10", nowText: "5" }], { was: "Jan", now: "Feb" }],
};

test("every chart runs from its own source, as the interactive page ships it", () => {
  for (const [name, args] of Object.entries(samples)) {
    const alone = new Function(`return (${(charts as any)[name].toString()})`)();
    const svg = alone(...args);
    assert.match(svg, /^<svg /, name);
    assert.doesNotMatch(svg, /NaN|undefined|Infinity/, name);
  }
});

test("blocks and squares count what they say", () => {
  assert.equal(count(blocksSvg(samples.blocksSvg[0] as any), /<rect/g), 1 + 3);        // 25 / 10 = 2.5: two blocks and a half
  assert.equal(count(waffleSvg(samples.waffleSvg[0] as any), /<rect/g), 100);
  assert.equal(count(calendarSvg({}, "2026-01-01", "2026-02-01", { unit: "merged" }), /class="day"/g), 31);
});

test("lower cost is drawn as better, and text from labels is escaped", () => {
  const color = (now: number) => /<rect[^>]*fill="(#\w+)"/.exec(shiftSvg([{ label: "Cost", was: 10, now, better: "down", wasText: "", nowText: "" }], { was: "a", now: "b" }))![1];
  assert.equal(color(5), "#151B46");
  assert.equal(color(20), "#ED4824");
  assert.ok(!rangeSvg([{ name: "", rows: [{ label: "<b>x", a: 1, b: 2 }] }]).includes("<b>"));
});

test("empty data draws nothing instead of failing", () => {
  assert.equal(flowSvg([], {}), "");
  assert.equal(pathSvg([], { x: "", y: "" }), "");
  assert.equal(gapSvg([], { low: "", high: "" }), "");
  assert.equal(rangeSvg([]), "");
  assert.equal(shiftSvg([], { was: "", now: "" }), "");
  assert.equal(waffleSvg([]), "");
});
