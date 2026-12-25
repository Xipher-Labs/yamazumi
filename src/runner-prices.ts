// List prices of hosted CI runners (config/runner-prices.json), reviewed every quarter.
import { readFileSync } from "node:fs";

export type RunnerProvider = { name: string; billing: "minute" | "second"; source: string; note?: string; sizes: { vcpus: number; usd: number }[] };
type Raw = Omit<RunnerProvider, "sizes"> & { sizes: Record<string, number> };

const raw = JSON.parse(readFileSync(new URL("../config/runner-prices.json", import.meta.url), "utf8")) as { checked: string; github: Raw; others: Raw[] };
const provider = (p: Raw): RunnerProvider => ({ ...p, sizes: Object.entries(p.sizes).map(([v, usd]) => ({ vcpus: Number(v), usd })).sort((a, b) => a.vcpus - b.vcpus) });

export const PRICES_CHECKED = raw.checked;
export const GITHUB = provider(raw.github);
export const OTHERS = raw.others.map(provider);
export const PRICES_MAX_AGE_DAYS = 100; // a quarter and a few days

/** The smallest size sold with at least these vCPUs; null when the provider sells none that large. */
export const sizeFor = (p: RunnerProvider, vcpus: number) => p.sizes.find((s) => s.vcpus >= vcpus) ?? null;
export const pricesAgeDays = (now = Date.now()) => Math.floor((now - Date.parse(PRICES_CHECKED)) / 864e5);
export const pricesStale = (now = Date.now()) => pricesAgeDays(now) > PRICES_MAX_AGE_DAYS;
