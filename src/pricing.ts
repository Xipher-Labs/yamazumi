// API-equivalent cost of a model call from published list prices (config/prices.json).
// Reasoning tokens are a subset of output tokens for both Anthropic and OpenAI, so they are
// never added on top.
import { readFileSync } from "node:fs";

export type Price = { input: number; cache_read: number; cache_write: number; output: number };
export type Usage = { model: string | null; input_tokens: number; cache_read_tokens: number; cache_write_tokens: number; output_tokens: number };

export function loadPricer(path: string): (u: Usage) => number | null {
  const prices: Record<string, Price> = JSON.parse(readFileSync(path, "utf8")).models ?? {};
  const keys = Object.keys(prices).sort((a, b) => b.length - a.length); // longest matching key wins
  return (u) => {
    const p = u.model ? prices[keys.find((k) => u.model!.includes(k)) ?? ""] : undefined;
    if (!p) return null;
    return (u.input_tokens * p.input + u.cache_read_tokens * p.cache_read + u.cache_write_tokens * p.cache_write + u.output_tokens * p.output) / 1e6;
  };
}
