// Server-side truth: pull requests from GitHub (via the authenticated `gh` CLI).
import type { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { primaryIssueFromBody } from "../issue.ts";

const QUERY = `query($owner:String!,$name:String!,$cursor:String){
  repository(owner:$owner,name:$name){
    pullRequests(first:50, after:$cursor, orderBy:{field:UPDATED_AT,direction:DESC}){
      pageInfo{hasNextPage endCursor}
      nodes{
        number title state isDraft createdAt updatedAt mergedAt closedAt headRefName baseRefName
        additions deletions changedFiles author{login} body
        labels(first:20){nodes{name}}
        reviews{totalCount} comments{totalCount}
        commits(first:100){totalCount nodes{commit{messageBody}}}
        timelineItems(first:100, itemTypes:[READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, AUTO_MERGE_ENABLED_EVENT,
            ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, MERGED_EVENT]){
          nodes{
            __typename
            ... on ReadyForReviewEvent{createdAt}
            ... on ConvertToDraftEvent{createdAt}
            ... on AutoMergeEnabledEvent{createdAt}
            ... on AddedToMergeQueueEvent{createdAt}
            ... on RemovedFromMergeQueueEvent{createdAt reason}
            ... on MergedEvent{createdAt}
          }
        }
      }
    }
  }
}`;

// GITHUB_TOKEN (containers, hub) → GraphQL over fetch; otherwise the authenticated `gh` CLI.
async function graphql(vars: Record<string, string | null>, log: (s: string) => void): Promise<any> {
  const token = process.env.GITHUB_TOKEN;
  for (let attempt = 0; ; attempt++) {
    try {
      if (token) {
        const res = await fetch("https://api.github.com/graphql", {
          method: "POST",
          headers: { authorization: `bearer ${token}`, "content-type": "application/json", "user-agent": "yamazumi" },
          body: JSON.stringify({ query: QUERY, variables: vars }),
        });
        const j: any = await res.json();
        if (!res.ok || j.errors) throw new Error(`GitHub GraphQL ${res.status}: ${JSON.stringify(j.errors ?? j).slice(0, 300)}`);
        return j;
      }
      const args = ["api", "graphql", "-f", `query=${QUERY}`];
      for (const [k, v] of Object.entries(vars)) if (v != null) args.push("-F", `${k}=${v}`);
      return JSON.parse(execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
    } catch (e) {
      if (attempt === 3) throw e;
      log(`[github] retry ${attempt + 1}`);
    }
  }
}

export async function collectGithub(db: DatabaseSync, repo: string, since: string, log = console.error, issuePattern?: string) {
  const [owner, name] = repo.split("/");
  const up = db.prepare(`INSERT OR REPLACE INTO prs
    (repo,number,title,state,is_draft,author,head_ref,base_ref,created_at,merged_at,closed_at,additions,deletions,changed_files,commits,codex_rounds,reviews,comments,labels,review_tier,executor,primary_issue)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  // Lifecycle events DevLake does not model: draft/ready, auto-merge, merge queue in/out.
  const delEv = db.prepare("DELETE FROM pr_events WHERE repo = ? AND number = ?");
  const delTr = db.prepare("DELETE FROM pr_session_trailers WHERE repo = ? AND number = ?");
  const upTr = db.prepare("INSERT OR IGNORE INTO pr_session_trailers(repo, number, tool, session_id) VALUES (?,?,?,?)");
  const upEv = db.prepare("INSERT OR IGNORE INTO pr_events(repo,number,kind,at,detail) VALUES (?,?,?,?,?)");
  // Incremental: pull requests are read newest-updated first, down to the last sync (minus an
  // hour of overlap) or `since`, whichever is later. A PR created long ago but merged today is
  // refreshed too.
  db.exec("CREATE TABLE IF NOT EXISTS sync_state (repo TEXT NOT NULL, source TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (repo, source))");
  const last = (db.prepare("SELECT at FROM sync_state WHERE repo=? AND source='github-prs'").get(repo) as any)?.at as string | undefined;
  const overlap = last ? new Date(Date.parse(last) - 36e5).toISOString() : "";
  const cutoff = overlap > since ? overlap : since;
  const startedAt = new Date().toISOString();
  let cursor: string | null = null, total = 0;
  for (;;) {
    const page = (await graphql({ owner, name, cursor }, log)).data.repository.pullRequests;
    let older = false;
    db.exec("BEGIN");
    for (const pr of page.nodes) {
      if (pr.updatedAt < cutoff) { older = true; break; }
      const body: string = pr.body ?? "";
      const tier = body.match(/Review tier:\s*\**\s*([DNS])\b/i)?.[1]?.toUpperCase() ?? null;
      const executor = body.match(/Executor:\s*\**\s*([A-Za-z][\w.-]{0,40})/)?.[1] ?? null;
      const issue = primaryIssueFromBody(body, issuePattern);
      const rounds = new Set<string>();
      delTr.run(repo, pr.number);
      for (const c of pr.commits.nodes) {
        const msg = c.commit.messageBody ?? "";
        for (const m of msg.matchAll(/codex-review-round-(\d+)/g)) rounds.add(m[1]);
        // Agent-Session: <session id> or <tool>/<session id> (docs/ATTRIBUTION.md)
        for (const m of msg.matchAll(/^Agent-Session:\s*(?:([\w.-]+)\/)?([\w-]{6,128})\s*$/gim)) upTr.run(repo, pr.number, m[1] ?? null, m[2]);
      }
      up.run(repo, pr.number, pr.title, pr.state, pr.isDraft ? 1 : 0, pr.author?.login ?? null, pr.headRefName,
        pr.baseRefName, pr.createdAt, pr.mergedAt, pr.closedAt, pr.additions, pr.deletions, pr.changedFiles,
        pr.commits.totalCount, rounds.size, pr.reviews.totalCount, pr.comments.totalCount,
        pr.labels.nodes.map((l: any) => l.name).join(","), tier, executor, issue);
      delEv.run(repo, pr.number);
      for (const ev of pr.timelineItems?.nodes ?? []) {
        if (ev?.createdAt) upEv.run(repo, pr.number, ev.__typename, ev.createdAt, ev.reason ?? null);
      }
      total++;
    }
    db.exec("COMMIT");
    if (total % 500 < 50) log(`[github] ${total} PRs`);
    if (older || !page.pageInfo.hasNextPage) break;
    cursor = page.pageInfo.endCursor;
  }
  db.prepare("INSERT OR REPLACE INTO sync_state (repo, source, at) VALUES (?, 'github-prs', ?)").run(repo, startedAt);
  log(`[github] ${total} PRs updated since ${cutoff.slice(0, 16)}`);
}
