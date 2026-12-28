// Read Prometheus range-query responses. One series per host and signal.
// Live queries are optional. This importer does not attribute samples to cgroups or jobs,
// or correlate host pressure with merge-queue waits.
const units = {
  busyCores: "cores", cpuPressure: "ratio", ioPressure: "ratio", memoryPressure: "ratio",
  throttle: "ratio", diskLatency: "seconds", network: "bytes/s", peakRss: "bytes",
  cacheHits: "ratio", oomIncrease: "events/window", steal: "ratio", cpuRate: "CPU seconds/s",
} as const;

export type TelemetryRow = {
  host: string; name: string; unit: string; samples: number; missing: number; gaps: number;
  step: number | null; aligned: boolean; mean: number | null; p95: number | null; peak: number | null;
};

export function summarizeTelemetry(input: Record<string, any>, from: string, to: string): TelemetryRow[] {
  const lo = Date.parse(from) / 1000, hi = Date.parse(to) / 1000;
  if (!(lo < hi)) throw new Error("Invalid telemetry window");
  const rows: TelemetryRow[] = [];
  for (const [name, response] of Object.entries(input)) {
    if (!Object.hasOwn(units, name) || response?.status !== "success" || response.data?.resultType !== "matrix")
      throw new Error("Expected a supported Prometheus matrix: " + name);
    const unit = units[name as keyof typeof units];
    const hosts = new Set<string>();
    for (const series of response.data.result ?? []) {
      const host = series.metric?.host ?? series.metric?.instance;
      if (!host || hosts.has(host)) throw new Error("Aggregate to one series per host for " + name);
      hosts.add(host);
      const samples: number[] = [];
      const stamps: number[] = [];
      let missing = 0;
      for (const [ts, raw] of series.values ?? []) {
        if (!Number.isFinite(ts)) throw new Error("Invalid sample timestamp");
        if (ts < lo || ts >= hi) continue;
        stamps.push(ts);
        const v = raw == null || raw === "" ? NaN : Number(raw);
        if (!Number.isFinite(v) || v < 0 || (unit === "ratio" && v > 1)) missing++;
        else samples.push(v);
      }
      stamps.sort((a, b) => a - b);
      const deltas = stamps.slice(1).map((ts, i) => ts - stamps[i]).filter((d) => d > 0).sort((a, b) => a - b);
      const step = deltas.length ? deltas[Math.floor((deltas.length - 1) / 2)] : null;
      let gaps = 0;
      if (step) {
        for (let i = 1; i < stamps.length; i++) {
          const skipped = Math.round((stamps[i] - stamps[i - 1]) / step) - 1;
          if (skipped > 0) gaps += skipped;
        }
      }
      if (step && stamps.length) {
        const lead = Math.round((stamps[0] - lo) / step);
        if (lead > 0) gaps += lead;
        const trail = Math.round((hi - stamps.at(-1)!) / step) - 1;
        if (trail > 0) gaps += trail;
      }
      const aligned = step == null || stamps.every((ts) => Math.abs((ts - lo) / step - Math.round((ts - lo) / step)) < 1e-6);
      samples.sort((a, b) => a - b);
      const n = samples.length;
      rows.push({
        host, name, unit, samples: n, missing, gaps, step, aligned,
        mean: n ? samples.reduce((a, b) => a + b, 0) / n : null,
        p95: n ? samples[Math.ceil(n * 0.95) - 1] : null,
        peak: samples.at(-1) ?? null,
      });
    }
  }
  return rows;
}

export function alignWindow(from: string, to: string, step: number) {
  if (!(step > 0) || !Number.isFinite(step)) throw new Error("Telemetry step must be a positive number of seconds");
  const lo = Date.parse(from) / 1000, hi = Date.parse(to) / 1000;
  if (!(lo < hi)) throw new Error("Invalid telemetry window");
  return { start: Math.floor(lo / step) * step, end: Math.ceil(hi / step) * step, step };
}

export async function fetchPrometheusRange(base: string, queries: Record<string, string>, from: string, to: string, step: number) {
  const window = alignWindow(from, to, step);
  const root = base.replace(/\/+$/, "");
  const out: Record<string, any> = {};
  for (const [name, query] of Object.entries(queries)) {
    if (!query) throw new Error("Empty Prometheus query for " + name);
    const url = `${root}/api/v1/query_range?query=${encodeURIComponent(query)}&start=${window.start}&end=${window.end}&step=${window.step}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Prometheus ${res.status} for ${name}`);
    out[name] = await res.json();
  }
  return out;
}
