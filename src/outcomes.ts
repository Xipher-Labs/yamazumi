// Where agent spend went, including work that never shipped: merged, still open, closed
// without merging, reverted, on a branch that never became a PR, or with no branch at all.
// Coordination is split over PRs by coord_alloc and follows each PR's outcome.
import type { DatabaseSync } from "node:sqlite";
import { loadPricer } from "./pricing.ts";

export type Outcome = "merged" | "reverted" | "open" | "closed";
export type Bucket = `direct:${Outcome}` | `coord:${Outcome}` | "coord:unallocated" | "unattr:branch-no-pr" | "unattr:after-close" | "unattr:no-branch";

export type Outcomes = {
  total: number; buckets: Partial<Record<Bucket, number>>; weekly: Record<string, Partial<Record<Bucket, number>>>;
  opened: Record<Outcome, number>; mergedByWeek: Record<string, number>; merged: number; unpriced: number;
  closedMedianHours: number | null; byModelFamily: Record<string, number>;
};

const BASE = /^(main|master|staging|develop|HEAD)$/;
export const weekOf = (day: string) => { const t = new Date(day.slice(0, 10) + "T00:00:00Z"); return new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10); };

export function outcomes(db: DatabaseSync, repo: string, pricesPath: string, from: string, to: string): Outcomes {
  const price = loadPricer(pricesPath);
  const name = repo.split("/")[1].toLowerCase();
  const prs = new Map<number, any>();
  const reverted = new Set<number>();
  for (const p of db.prepare(`SELECT number, title, head_ref, created_at, merged_at, closed_at FROM prs WHERE repo=?
      AND NOT (coalesce(head_ref, '') LIKE 'release/%' OR coalesce(head_ref, '') IN (SELECT DISTINCT base_ref FROM prs WHERE repo=? AND base_ref IS NOT NULL))`).all(repo, repo) as any[]) {
    prs.set(p.number, p);
    if (p.merged_at && /^Revert\b/i.test(p.title ?? "")) for (const m of String(p.title).matchAll(/#(\d+)/g)) reverted.add(Number(m[1]));
  }
  const outcome = (n: number | null): Outcome | null => {
    const p = n == null ? null : prs.get(n);
    if (!p) return null;
    return p.merged_at ? (reverted.has(n!) ? "reverted" : "merged") : p.closed_at ? "closed" : "open";
  };
  const shares = new Map<string, { n: number; share: number }[]>();
  for (const r of db.prepare("SELECT tool, session_id, pr_number n, share FROM coord_alloc").all() as any[]) {
    const k = r.tool + "\t" + r.session_id;
    (shares.get(k) ?? shares.set(k, []).get(k)!).push(r);
  }
  const res: Outcomes = { total: 0, buckets: {}, weekly: {}, opened: { merged: 0, reverted: 0, open: 0, closed: 0 }, mergedByWeek: {}, merged: 0, unpriced: 0, closedMedianHours: null, byModelFamily: {} };
  const add = (b: Bucket, usd: number, day: string) => {
    res.buckets[b] = (res.buckets[b] ?? 0) + usd; res.total += usd;
    const w = (res.weekly[weekOf(day)] ??= {}); w[b] = (w[b] ?? 0) + usd;
  };
  const rows = db.prepare(`SELECT c.tool, c.session_id, c.model, c.branch, substr(c.ts, 1, 10) d, a.rule, a.pr_number, a.note,
      coalesce(c.cwd, (SELECT s.start_cwd FROM sessions s WHERE s.tool = c.tool AND s.session_id = c.session_id)) cwd,
      sum(c.input_tokens) input_tokens, sum(c.cache_read_tokens) cache_read_tokens, sum(c.cache_write_tokens) cache_write_tokens,
      sum(c.output_tokens) output_tokens, count(*) calls
    FROM llm_calls c JOIN call_attr a USING(tool, call_id) WHERE c.ts >= ? AND c.ts < ? GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`).iterate(from, to) as Iterable<any>;
  for (const r of rows) {
    const inScope = (r.pr_number != null && prs.has(r.pr_number)) || String(r.cwd ?? "").toLowerCase().includes(name);
    if (!inScope) continue;
    const usd = price(r);
    if (usd == null) { res.unpriced += r.calls; continue; }
    const fam = /claude|opus|sonnet|haiku|fable/i.test(r.model ?? "") ? "Anthropic" : /gpt|codex|^o\d/i.test(r.model ?? "") ? "OpenAI" : "Other";
    res.byModelFamily[fam] = (res.byModelFamily[fam] ?? 0) + usd;
    if (["1-branch", "2-orca-dispatch", "3-worktree", "4-session"].includes(r.rule)) {
      const o = outcome(r.pr_number);
      if (o) add(`direct:${o}`, usd, r.d); else add("unattr:no-branch", usd, r.d);
    } else if (r.rule === "5-coordination") {
      const sh = (shares.get(r.tool + "\t" + r.session_id) ?? []).filter((s) => outcome(s.n));
      const sum = sh.reduce((a, s) => a + s.share, 0);
      for (const s of sh) add(`coord:${outcome(s.n)!}`, usd * s.share, r.d);
      if (sum < 0.999) add("coord:unallocated", usd * (1 - sum), r.d);
    } else if (r.note === "after-close") add("unattr:after-close", usd, r.d);
    else add(r.branch && !BASE.test(r.branch) ? "unattr:branch-no-pr" : "unattr:no-branch", usd, r.d);
  }
  const closedAges: number[] = [];
  for (const p of prs.values()) {
    if (p.created_at >= from && p.created_at < to) res.opened[outcome(p.number)!]++;
    if (p.merged_at && p.merged_at >= from && p.merged_at < to) { res.merged++; const w = weekOf(p.merged_at); res.mergedByWeek[w] = (res.mergedByWeek[w] ?? 0) + 1; }
    if (p.closed_at && !p.merged_at && p.created_at >= from) closedAges.push((Date.parse(p.closed_at) - Date.parse(p.created_at)) / 36e5);
  }
  closedAges.sort((a, b) => a - b);
  res.closedMedianHours = closedAges.length ? closedAges[closedAges.length >> 1] : null;
  return res;
}

export const sumOf = (o: Outcomes, prefix: string) => Object.entries(o.buckets).filter(([k]) => k.startsWith(prefix) || k.endsWith(prefix)).reduce((a, [, v]) => a + (v ?? 0), 0);
