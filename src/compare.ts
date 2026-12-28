// Before/after comparison around a cut (a policy or CI change landing). Both windows have the
// same length: `span` hours before the cut and up to `span` hours after it (less if the after
// window has not finished yet, in which case the before window shrinks to match).
//
// Definitions agreed with the reference codebase's CI maintainers: a merge group's duration counts
// only green groups, from the first run created for its head SHA to the last run finished.
// Throughput is shown per clock hour and per hour with at least one PR in the queue.
import type { DatabaseSync } from "node:sqlite";

const fmt = (x: number | null | undefined, d = 1) =>
  x == null || !Number.isFinite(x) ? "–" : x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });

function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

type Window = { from: string; to: string; hours: number };

/** Hours inside the window with at least one PR in the merge queue (union of queue stints). */
function activeQueueHours(db: DatabaseSync, repo: string, w: Window): number {
  const stints = db.prepare(`WITH a AS (SELECT number, at, ROW_NUMBER() OVER (PARTITION BY number ORDER BY at) k
        FROM pr_events WHERE repo=? AND kind='AddedToMergeQueueEvent'),
      r AS (SELECT number, at, ROW_NUMBER() OVER (PARTITION BY number ORDER BY at) k
        FROM pr_events WHERE repo=? AND kind='RemovedFromMergeQueueEvent')
    SELECT a.at s, coalesce(r.at, ?) e FROM a LEFT JOIN r ON r.number = a.number AND r.k = a.k
    WHERE a.at < ? AND coalesce(r.at, ?) > ? ORDER BY a.at`).all(repo, repo, w.to, w.to, w.to, w.from) as { s: string; e: string }[];
  const lo = Date.parse(w.from), hi = Date.parse(w.to);
  let total = 0, curS = -1, curE = -1;
  for (const { s, e } of stints) {
    const a = Math.max(lo, Date.parse(s)), b = Math.min(hi, Date.parse(e));
    if (b <= a) continue;
    if (a > curE) { if (curE > curS) total += curE - curS; curS = a; curE = b; } else curE = Math.max(curE, b);
  }
  if (curE > curS) total += curE - curS;
  return total / 3600e3;
}

function metrics(db: DatabaseSync, repo: string, w: Window, base: string) {
  const one = (sql: string, ...p: any[]) => db.prepare(sql).get(...p) as any;
  const col = (sql: string, ...p: any[]) => (db.prepare(sql).all(...p) as any[]).map((r) => r.v as number);
  // A merge group is the set of merge_group runs sharing a head SHA; its duration runs from
  // the first run created to the last run finished.
  const groups = db.prepare(`SELECT conclusion_set, minutes FROM (
      SELECT group_concat(DISTINCT conclusion) conclusion_set,
             (julianday(max(updated_at)) - julianday(min(created_at))) * 1440 minutes
      FROM ci_runs WHERE repo=? AND event='merge_group' AND created_at >= ? AND created_at < ? AND head_sha IS NOT NULL
      GROUP BY head_sha HAVING count(*) = sum(CASE WHEN status='completed' AND conclusion IS NOT NULL THEN 1 ELSE 0 END))`).all(repo, w.from, w.to) as { conclusion_set: string; minutes: number }[];
  const ok = groups.filter((g) => g.conclusion_set === "success");
  const merged = one(`SELECT count(*) n FROM prs WHERE repo=? AND base_ref=? AND merged_at >= ? AND merged_at < ?`, repo, base, w.from, w.to).n;
  const q = one(`SELECT sum(kind='AddedToMergeQueueEvent') adds,
      sum(kind='RemovedFromMergeQueueEvent' AND lower(detail)='merged') merged_out,
      sum(kind='RemovedFromMergeQueueEvent' AND lower(detail)='manual') manual
    FROM pr_events WHERE repo=? AND at >= ? AND at < ?`, repo, w.from, w.to);
  const waits = col(`SELECT max(0, (julianday(j.started_at) - julianday(j.created_at)) * 1440) v
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id)
    WHERE j.repo=? AND j.hosted=0 AND j.started_at IS NOT NULL AND r.created_at >= ? AND r.created_at < ?`, repo, w.from, w.to);
  const runner = one(`SELECT sum(max(0, (julianday(j.completed_at) - julianday(j.started_at)) * 24)) h,
      sum(CASE WHEN r.conclusion='cancelled' THEN max(0, (julianday(j.completed_at) - julianday(j.started_at)) * 24) END) h_cancelled,
      count(DISTINCT r.run_id) sampled
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE j.repo=? AND r.created_at >= ? AND r.created_at < ?`, repo, w.from, w.to);
  const runs = one(`SELECT count(*) n FROM ci_runs WHERE repo=? AND created_at >= ? AND created_at < ? AND status='completed'`, repo, w.from, w.to).n;
  const scale = runner.sampled ? runs / runner.sampled : NaN;
  return {
    groups: groups.length,
    groupFailed: groups.length ? groups.filter((g) => /failure/.test(g.conclusion_set ?? "")).length / groups.length : NaN,
    groupCancelled: groups.length ? groups.filter((g) => /cancelled/.test(g.conclusion_set ?? "")).length / groups.length : NaN,
    p50: quantile(ok.map((g) => g.minutes), 0.5),
    p90: quantile(ok.map((g) => g.minutes), 0.9),
    merged, perHour: merged / w.hours, activeH: activeQueueHours(db, repo, w),
    adds: q.adds ?? 0, yield: q.adds ? (q.merged_out ?? 0) / q.adds : NaN, manual: q.manual ?? 0,
    waitP90: quantile(waits, 0.9), waitOver5: waits.length ? waits.filter((x) => x > 5).length / waits.length : NaN,
    runnerH: runner.h * scale, cancelledH: (runner.h_cancelled ?? 0) * scale,
    runnerHPerPr: merged ? (runner.h * scale) / merged : NaN, sampled: runner.sampled,
  };
}

/** The cut after a set of PRs: the latest merge among them. Fails while any is unmerged. */
export function cutAfterPrs(db: DatabaseSync, repo: string, numbers: number[]): string {
  const rows = numbers.map((n) => ({ n, at: (db.prepare("SELECT merged_at FROM prs WHERE repo=? AND number=?").get(repo, n) as any)?.merged_at as string | undefined }));
  const open = rows.filter((r) => !r.at).map((r) => `#${r.n}`);
  if (open.length) throw new Error(`not merged yet (or not collected): ${open.join(", ")}`);
  return rows.map((r) => r.at!).sort().at(-1)!;
}

/** Most common pull-request base in the ledger, which is the repository default branch for a trunk flow. */
export function inferBase(db: DatabaseSync, repo: string): string {
  const row = db.prepare(`SELECT base_ref b, count(*) n FROM prs WHERE repo=? AND base_ref IS NOT NULL AND base_ref <> ''
    GROUP BY 1 ORDER BY n DESC, b LIMIT 1`).get(repo) as { b: string } | undefined;
  return row?.b ?? "main";
}

export function compare(db: DatabaseSync, repo: string, cut: string, spanHours: number, base?: string): string {
  base ??= inferBase(db, repo);
  const cutMs = Date.parse(cut);
  const afterH = Math.min(spanHours, (Date.now() - cutMs) / 3600e3);
  if (afterH <= 0) throw new Error(`cut ${cut} is in the future`);
  const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";
  const before: Window = { from: iso(cutMs - afterH * 3600e3), to: iso(cutMs), hours: afterH };
  const after: Window = { from: iso(cutMs), to: iso(cutMs + afterH * 3600e3), hours: afterH };
  const b = metrics(db, repo, before, base), a = metrics(db, repo, after, base);
  const pct = (x: number) => (Number.isFinite(x) ? fmt(100 * x) + "%" : "–");
  const rows: [string, string, string][] = [
    ["Merge groups", fmt(b.groups, 0), fmt(a.groups, 0)],
    ["Merge group minutes, P50 (green groups)", fmt(b.p50), fmt(a.p50)],
    ["Merge group minutes, P90 (green groups)", fmt(b.p90), fmt(a.p90)],
    ["Groups with a failed run", pct(b.groupFailed), pct(a.groupFailed)],
    ["Groups with a cancelled run", pct(b.groupCancelled), pct(a.groupCancelled)],
    [`PRs merged into ${base}`, fmt(b.merged, 0), fmt(a.merged, 0)],
    ["PRs merged per clock hour", fmt(b.perHour, 2), fmt(a.perHour, 2)],
    ["Hours with the queue active", fmt(b.activeH), fmt(a.activeH)],
    ["PRs merged per active-queue hour", fmt(b.merged / b.activeH, 2), fmt(a.merged / a.activeH, 2)],
    ["Queue entries", fmt(b.adds, 0), fmt(a.adds, 0)],
    ["Queue yield (merged ÷ entries)", fmt(b.yield, 2), fmt(a.yield, 2)],
    ["Manual removals", fmt(b.manual, 0), fmt(a.manual, 0)],
    ["Self-hosted runner wait P90 (min)", fmt(b.waitP90), fmt(a.waitP90)],
    ["Jobs waiting > 5 min", pct(b.waitOver5), pct(a.waitOver5)],
    ["Runner hours (estimated)", fmt(b.runnerH, 0), fmt(a.runnerH, 0)],
    ["Runner hours in cancelled runs", fmt(b.cancelledH, 0), fmt(a.cancelledH, 0)],
    ["Runner hours per merged PR", fmt(b.runnerHPerPr), fmt(a.runnerHPerPr)],
  ];
  return [
    `## Before / after ${cut}`, "",
    `Before: ${before.from} → ${before.to}. After: ${after.from} → ${after.to} (${fmt(afterH)} h each).`,
    `Runner hours are scaled from sampled jobs (${b.sampled} and ${a.sampled} sampled runs).`, "",
    "| Metric | Before | After |", "|---|---|---|",
    ...rows.map((r) => `| ${r.join(" | ")} |`), "",
  ].join("\n");
}
