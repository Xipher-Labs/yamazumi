// One row per resolved change, in the contract the web reports import:
//   id,date,repo,direct_usd,coordination_usd,tokens,minutes,status
//
// - date: day the PR merged, or closed without merging (UTC).
// - direct_usd: API-equivalent cost of calls attributed to the PR by rules 1-4.
// - coordination_usd: the PR's share of coordination sessions (coord_alloc).
// - tokens: output tokens of those direct and allocated coordination calls.
// - minutes: from PR creation to resolution.
// - status: discarded (closed unmerged, or reverted by a merged "Revert" PR that names it),
//   pending (merged less than `windowDays` ago), kept (merged, window elapsed, not reverted).
// Promotion PRs (head is a branch other PRs target, or release/*) are not changes and are left out.
// Calls whose model has no price are left out of the dollar columns, never counted as zero;
// the count is reported on stderr.
import type { DatabaseSync } from "node:sqlite";
import { loadPricer } from "./pricing.ts";

export class NoAttributionError extends Error {
  constructor() { super("No attribution yet. Run `yamazumi collect --repo owner/name` and `yamazumi attribute --repo owner/name` first."); }
}

export type ChangeRow = { id: string; date: string; repo: string; direct_usd: number; coordination_usd: number; tokens: number; minutes: number; status: "kept" | "discarded" | "pending" };

const REVERT = /^Revert\b/i;
const PR_REF = /#(\d+)/g;

export function exportChanges(db: DatabaseSync, repo: string, pricesPath: string, opts: { from?: string; to?: string; windowDays?: number; asOf?: string; unpricedPrs?: Set<number> } = {}): ChangeRow[] {
  const missing = ["call_attr", "coord_alloc"].filter((t) => !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t));
  if (missing.length) throw new NoAttributionError();
  const price = loadPricer(pricesPath);
  const windowDays = opts.windowDays ?? 30;
  const asOf = opts.asOf ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(asOf))) throw new Error("Invalid asOf timestamp");
  const from = opts.from ?? "0000";
  const to = opts.to ?? "9999"; // exclusive, like every other period in the ledger
  // Promotions (a long-lived branch such as staging, or release/*, merged into another branch)
  // move changes that were already counted; they are not changes themselves.
  const prs = db.prepare(`SELECT number, title, created_at, merged_at, closed_at FROM prs
    WHERE repo=? AND coalesce(merged_at, closed_at) IS NOT NULL AND coalesce(merged_at, closed_at) >= ? AND coalesce(merged_at, closed_at) < ? AND julianday(coalesce(merged_at, closed_at)) <= julianday(?)
      AND NOT (coalesce(head_ref, '') LIKE 'release/%' OR coalesce(head_ref, '') IN (SELECT DISTINCT base_ref FROM prs WHERE repo=? AND base_ref IS NOT NULL AND julianday(created_at)<=julianday(?)))`).all(repo, from, to, asOf, repo, asOf) as any[];

  const reverted = new Set<number>();
  for (const p of db.prepare("SELECT title FROM prs WHERE repo=? AND julianday(merged_at) <= julianday(?)").all(repo, asOf) as { title: string }[])
    if (REVERT.test(p.title ?? "")) for (const m of p.title.matchAll(PR_REF)) reverted.add(Number(m[1]));

  const cost = new Map<number, { direct: number; coord: number; tokens: number }>();
  const add = (n: number, k: "direct" | "coord", usd: number, out: number) => {
    const c = cost.get(n) ?? { direct: 0, coord: 0, tokens: 0 };
    c[k] += usd; c.tokens += out; cost.set(n, c);
  };
  // Aggregate tokens per model in SQL first: pricing is linear in tokens.
  let unpriced = 0;
  const sums = "sum(c.input_tokens) input_tokens, sum(c.cache_read_tokens) cache_read_tokens, sum(c.cache_write_tokens) cache_write_tokens, sum(c.output_tokens) output_tokens, count(*) calls";
  for (const r of db.prepare(`SELECT a.pr_number n, c.model, ${sums}
      FROM llm_calls c JOIN call_attr a USING(tool, call_id)
      WHERE a.rule IN ('1-branch','2-orca-dispatch','3-worktree','4-session') AND a.pr_number IS NOT NULL
      AND julianday(c.ts)<=julianday(?) GROUP BY a.pr_number, c.model`).all(asOf) as any[]) {
    const usd = price(r);
    if (usd == null) { unpriced += r.calls; opts.unpricedPrs?.add(r.n); }
    add(r.n, "direct", usd ?? 0, r.output_tokens);
  }
  const coordSessions = db.prepare(`SELECT c.tool, c.session_id, c.model, ${sums}
      FROM llm_calls c JOIN call_attr a USING(tool, call_id) WHERE a.rule = '5-coordination'
      AND julianday(c.ts)<=julianday(?) GROUP BY c.tool, c.session_id, c.model`).all(asOf) as any[];
  const shares = new Map<string, { n: number; share: number }[]>();
  for (const r of db.prepare("SELECT tool, session_id, pr_number n, share FROM coord_alloc").all() as any[]) {
    const k = r.tool + "\t" + r.session_id;
    (shares.get(k) ?? shares.set(k, []).get(k)!).push({ n: r.n, share: r.share });
  }
  for (const r of coordSessions) {
    const usd = price(r);
    if (usd == null) unpriced += r.calls;
    for (const { n, share } of shares.get(r.tool + "\t" + r.session_id) ?? []) {
      if (usd == null) opts.unpricedPrs?.add(n);
      add(n, "coord", (usd ?? 0) * share, Math.round(r.output_tokens * share));
    }
  }
  if (unpriced) console.error(`[changes] ${unpriced} calls have no price for their model; left out of the dollar columns`);

  const name = repo.split("/")[1];
  const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
  return prs.map((p) => {
    const end = p.merged_at ?? p.closed_at;
    const c = cost.get(p.number) ?? { direct: 0, coord: 0, tokens: 0 };
    const status = !p.merged_at || reverted.has(p.number) ? "discarded"
      : Date.parse(p.merged_at) + windowDays * 86400e3 > Date.parse(asOf) ? "pending" : "kept";
    return {
      id: `pr-${p.number}`, date: end.slice(0, 10), repo: name,
      direct_usd: round6(c.direct), coordination_usd: round6(c.coord), tokens: c.tokens,
      minutes: Math.max(0, Math.round((Date.parse(end) - Date.parse(p.created_at)) / 60e3)), status,
    } satisfies ChangeRow;
  }).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

export const CHANGE_FIELDS = ["id", "date", "repo", "direct_usd", "coordination_usd", "tokens", "minutes", "status"] as const;

export function changesCsv(rows: ChangeRow[]): string {
  return CHANGE_FIELDS.join(",") + "\n" + rows.map((r) => CHANGE_FIELDS.map((k) => r[k]).join(",")).join("\n") + "\n";
}
