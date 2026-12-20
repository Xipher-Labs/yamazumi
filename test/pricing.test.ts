import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPricer } from "../src/pricing.ts";

const price = loadPricer(new URL("./fixtures-prices.json", import.meta.url).pathname);

test("cost is linear in tokens and never adds reasoning on top of output", () => {
  const usd = price({ model: "model-a", input_tokens: 1e6, cache_read_tokens: 1e6, cache_write_tokens: 1e6, output_tokens: 1e6 });
  assert.equal(usd, 1 + 0.1 + 1.25 + 10);
});

test("the longest matching model key wins", () => {
  assert.equal(price({ model: "vendor/model-a-large-2026", input_tokens: 1e6, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0 }), 2);
});

test("an unknown model has no price, not a zero price", () => {
  assert.equal(price({ model: "unknown", input_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0 }), null);
});
