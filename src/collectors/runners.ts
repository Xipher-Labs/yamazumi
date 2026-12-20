// Snapshots of a repository's self-hosted runners: name, online status, busy flag and labels.
// One request per snapshot (`GET /repos/{repo}/actions/runners`, needs admin read on the repo).
// Taken on every `collect`, and every N seconds by `yamazumi watch:runners`, so the capacity
// report can use exact busy-runner counts instead of estimates from sampled jobs.
import type { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";

async function list(repo: string): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; ; page++) {
    const path = `repos/${repo}/actions/runners?per_page=100&page=${page}`;
    const token = process.env.GITHUB_TOKEN;
    const j = token
      ? await (await fetch(`https://api.github.com/${path}`, { headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "yamazumi" }, signal: AbortSignal.timeout(30_000) })).json()
      : JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", timeout: 30_000 }));
    if (!Array.isArray(j.runners)) throw new Error(j.message ?? "no runners in the response");
    out.push(...j.runners);
    if (out.length >= (j.total_count ?? 0) || !j.runners.length) return out;
  }
}

export async function snapshotRunners(db: DatabaseSync, repo: string, log = console.error): Promise<number> {
  let runners: any[];
  try { runners = await list(repo); } catch (e) { log(`[runners] skipped: ${(e as Error).message.slice(0, 160)}`); return 0; }
  const ts = new Date().toISOString().slice(0, 19) + "Z";
  const up = db.prepare("INSERT OR REPLACE INTO ci_runner_samples(repo, ts, runner, status, busy, labels) VALUES (?,?,?,?,?,?)");
  db.exec("BEGIN");
  for (const r of runners) up.run(repo, ts, r.name, r.status, r.busy ? 1 : 0, JSON.stringify((r.labels ?? []).map((l: any) => l.name)));
  db.exec("COMMIT");
  log(`[runners] ${runners.length} runners, ${runners.filter((r) => r.busy).length} busy`);
  return runners.length;
}

/** Snapshot every `seconds` until stopped. */
export async function watchRunners(db: DatabaseSync, repo: string, seconds: number) {
  for (;;) {
    try { await snapshotRunners(db, repo, () => {}); } catch (e) { console.error(`[runners] ${(e as Error).message}`); }
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}
