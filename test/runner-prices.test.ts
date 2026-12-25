import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runnerClassifier } from "../src/ci-cost.ts";
import { GITHUB, OTHERS, PRICES_CHECKED, pricesStale, sizeFor } from "../src/runner-prices.ts";

test("every price has a source, a rounding rule and grows with the size", () => {
  assert.match(PRICES_CHECKED, /^\d{4}-\d\d-\d\d$/);
  for (const p of [GITHUB, ...OTHERS]) {
    assert.match(p.source, /^https:\/\//); assert.ok(["minute", "second"].includes(p.billing));
    p.sizes.forEach((s, i) => assert.ok(s.usd > (p.sizes[i - 1]?.usd ?? 0), `${p.name} ${s.vcpus}`));
  }
});

test("a size not sold is priced at the next one up, never below what was asked", () => {
  const ubi = OTHERS.find((p) => p.name === "Ubicloud")!;
  assert.equal(sizeFor(ubi, 1)!.vcpus, 2);
  assert.equal(sizeFor(ubi, 32), null);
});

test("prices are flagged after a quarter", () => {
  const at = (days: number) => Date.parse(PRICES_CHECKED) + days * 864e5;
  assert.equal(pricesStale(at(95)), false);
  assert.equal(pricesStale(at(101)), true);
});

test("ci-cost and the documentation use the same prices", () => {
  const label: Record<string, string> = { Depot: "depot-ubuntu-24.04-4", Blacksmith: "blacksmith-4vcpu-ubuntu-2404", Ubicloud: "ubicloud-standard-4" };
  const doc = readFileSync(new URL("../docs/CI.md", import.meta.url), "utf8"), all = [GITHUB, ...OTHERS];
  assert.ok(doc.includes(`read on ${PRICES_CHECKED}`));
  for (const p of OTHERS) {
    const c = runnerClassifier()([label[p.name]], null, 0);
    assert.ok(Math.abs(c.usd_per_vcpu_minute! * 4 - sizeFor(p, 4)!.usd) < 1e-9, p.name); assert.equal(c.billing, p.billing);
  }
  assert.ok(doc.includes(`| vCPUs | ${all.map((p) => p.name).join(" | ")} |`));
  for (const v of [2, 4, 8, 16]) assert.ok(doc.includes(`| ${v} | ${all.map((p) => sizeFor(p, v)!.usd.toFixed(3)).join(" | ")} |`), `${v} vCPUs`);
});
