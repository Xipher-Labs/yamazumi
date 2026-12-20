// Merge-queue health from GitHub's merge_group runs and the PR timeline: how many groups the
// queue builds per merge, how many end cancelled or failed, how long a green group takes, and
// which workflow sets that time. A queue that builds many groups per merge is losing its work
// to restarts: when a group fails or a PR is removed, every group behind it is rebuilt.
import type { DatabaseSync } from "node:sqlite";

export type QueueHealth = {
  hours: number; groups: number; merges: number; groupsPerMerge: number | null; mergesPerHour: number;
  cancelledShare: number | null; failedShare: number | null; greenP50: number | null; greenP90: number | null;
  workflows: { workflow: string; runs: number; avgMin: number; failedShare: number; cancelledShare: number }[];
  slowestJobs: { name: string; runs: number; avgMin: number }[];
  removals: Record<string, number>;
};

const q = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * p)]; };

export function queueHealth(db: DatabaseSync, repo: string, from: string, to: string): QueueHealth {
  // The period ends at the last data point, so a window reaching past the last sync does not
  // dilute merges per hour.
  const lastSeen = (db.prepare(`SELECT max(t) t FROM (SELECT max(updated_at) t FROM ci_runs WHERE repo=? UNION ALL SELECT max(at) FROM pr_events WHERE repo=?)`).get(repo, repo) as any)?.t as string | undefined;
  if (lastSeen && lastSeen < to) to = new Date(Date.parse(lastSeen) + 1000).toISOString();
  const hours = Math.max(1e-9, (Date.parse(to) - Date.parse(from)) / 36e5);
  const groups = db.prepare(`SELECT head_sha, group_concat(DISTINCT conclusion) c, (julianday(max(updated_at)) - julianday(min(created_at))) * 1440 m
    FROM ci_runs WHERE repo=? AND event='merge_group' AND status='completed' AND created_at >= ? AND created_at < ? GROUP BY head_sha`).all(repo, from, to) as any[];
  const green = groups.filter((g) => !/failure|cancelled/.test(g.c ?? "")).map((g) => g.m as number);
  const merges = (db.prepare("SELECT count(*) n FROM pr_events WHERE repo=? AND kind='RemovedFromMergeQueueEvent' AND lower(detail)='merged' AND at >= ? AND at < ?").get(repo, from, to) as any).n as number;
  const removals = Object.fromEntries((db.prepare("SELECT lower(detail) d, count(*) n FROM pr_events WHERE repo=? AND kind='RemovedFromMergeQueueEvent' AND at >= ? AND at < ? GROUP BY 1").all(repo, from, to) as any[]).map((r) => [r.d ?? "unknown", r.n]));
  const workflows = (db.prepare(`SELECT workflow, count(*) runs, avg((julianday(updated_at) - julianday(coalesce(started_at, created_at))) * 1440) avgMin,
      avg(conclusion='failure') failedShare, avg(conclusion='cancelled') cancelledShare
    FROM ci_runs WHERE repo=? AND event='merge_group' AND status='completed' AND created_at >= ? AND created_at < ? GROUP BY 1 ORDER BY avgMin DESC LIMIT 8`).all(repo, from, to) as any[]);
  const slowestJobs = (db.prepare(`SELECT j.name, count(*) runs, avg(max(0, (julianday(j.completed_at) - julianday(j.started_at)) * 1440)) avgMin
    FROM ci_jobs j JOIN ci_runs r USING(repo, run_id) WHERE r.repo=? AND r.event='merge_group' AND r.created_at >= ? AND r.created_at < ? AND j.started_at IS NOT NULL AND j.conclusion = 'success'
    GROUP BY 1 HAVING runs >= 3 ORDER BY avgMin DESC LIMIT 8`).all(repo, from, to) as any[]);
  return {
    hours, groups: groups.length, merges, groupsPerMerge: merges ? groups.length / merges : null, mergesPerHour: merges / hours,
    cancelledShare: groups.length ? groups.filter((g) => /cancelled/.test(g.c ?? "")).length / groups.length : null,
    failedShare: groups.length ? groups.filter((g) => /failure/.test(g.c ?? "")).length / groups.length : null,
    greenP50: q(green, 0.5), greenP90: q(green, 0.9), workflows, slowestJobs, removals,
  };
}

const pct = (x: number | null) => (x == null ? "–" : (100 * x).toFixed(1) + "%");
const min = (x: number | null) => (x == null ? "–" : x.toFixed(1) + " min");

export function queueMarkdown(h: QueueHealth): string {
  const restarts = h.groupsPerMerge != null && h.groupsPerMerge > 1.5;
  return [`${h.groups} merge groups built for ${h.merges} merges in ${h.hours.toFixed(0)} h: ${h.mergesPerHour.toFixed(2)} merges per hour, ${h.groupsPerMerge?.toFixed(1) ?? "–"} groups per merge.`,
    `Groups with a cancelled run ${pct(h.cancelledShare)}, with a failed run ${pct(h.failedShare)}. A green group takes ${min(h.greenP50)} (P50), ${min(h.greenP90)} (P90).`,
    restarts ? "Most groups are rebuilt rather than merged: fewer failures and removals will raise throughput more than faster jobs or more parallel groups." : "", "",
    "| Workflow (merge_group) | Runs | Avg min | Failed | Cancelled |", "|---|---|---|---|---|",
    ...h.workflows.map((w) => `| ${w.workflow} | ${w.runs} | ${w.avgMin.toFixed(1)} | ${pct(w.failedShare)} | ${pct(w.cancelledShare)} |`), "",
    "Root-cause jobs exclude gates that fail because another job failed (verdict, fail-fast, trust checks).", "",
    "| Slowest successful jobs | Runs | Avg min |", "|---|---|---|", ...h.slowestJobs.map((j) => `| ${j.name} | ${j.runs} | ${j.avgMin.toFixed(1)} |`), "",
    "Removals from the queue: " + (Object.entries(h.removals).map(([k, v]) => `${k} ${v}`).join(", ") || "none"), ""].join("\n");
}
