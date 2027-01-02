import type { DatabaseSync } from "node:sqlite";
import type { ChangeRow } from "./export-changes.ts";

function empty() {
  return { prs: 0, kept: 0, pending: 0, discarded: 0, usd: 0, discardedUsd: 0 };
}
type Totals = ReturnType<typeof empty>;

function add(t: Totals, row: ChangeRow) {
  t.prs++;
  t[row.status]++;
  // The change contract uses six decimal places. Sum integer microdollars.
  const amount = Math.round(row.direct_usd * 1e6) + Math.round(row.coordination_usd * 1e6);
  t.usd += amount;
  if (row.status === "discarded") t.discardedUsd += amount;
}

function dollars(t: Totals) {
  return { ...t, usd: t.usd / 1e6, discardedUsd: t.discardedUsd / 1e6 };
}

// Pass the resolved changes for one repo, exactly as returned by exportChanges.
export function issueCosts(db: DatabaseSync, repo: string, rows: ChangeRow[]) {
  const links = new Map<string, string>();
  for (const p of db.prepare("SELECT number, primary_issue FROM prs WHERE repo=? AND primary_issue IS NOT NULL")
    .iterate(repo) as Iterable<{ number: number; primary_issue: string }>) {
    links.set("pr-" + p.number, p.primary_issue.trim());
  }
  const groups = new Map<string, Totals>();
  const linked = empty(), unlinked = empty();
  for (const row of rows) {
    const key = links.get(row.id);
    if (!key) { add(unlinked, row); continue; }
    add(linked, row);
    const group = groups.get(key) ?? empty();
    add(group, row);
    groups.set(key, group);
  }
  const issues = Array.from(groups, ([issue, t]) => ({ issue, ...dollars(t) }))
    .sort((a, b) => b.usd - a.usd || a.issue.localeCompare(b.issue));
  return {
    linked: dollars(linked), unlinked: dollars(unlinked),
    withMerge: issues.filter(i => i.kept + i.pending > 0).length, issues,
  };
}

// A conservative ceiling for aging merges when a local snapshot is stale.
export function observationEnd(db: DatabaseSync, repo: string): string | null {
  const row = db.prepare("SELECT max(coalesce(merged_at, closed_at)) AS last FROM prs WHERE repo=?")
    .get(repo) as { last: string | null };
  return row.last;
}
