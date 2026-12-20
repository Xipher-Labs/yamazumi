// Server-side truth: pull requests from GitHub (via the authenticated `gh` CLI).
import type { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";

const QUERY = `query($owner:String!,$name:String!,$cursor:String){
  repository(owner:$owner,name:$name){
    pullRequests(first:50, after:$cursor, orderBy:{field:CREATED_AT,direction:DESC}){
      pageInfo{hasNextPage endCursor}
      nodes{
        number title state isDraft createdAt mergedAt closedAt headRefName baseRefName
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

export async function collectGithub(db: DatabaseSync, repo: string, since: string, log = console.error) {
  const [owner, name] = repo.split("/");
  const up = db.prepare(`INSERT OR REPLACE INTO prs
    (repo,number,title,state,is_draft,author,head_ref,base_ref,created_at,merged_at,closed_at,additions,deletions,changed_files,commits,codex_rounds,reviews,comments,labels,review_tier,executor,primary_issue)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  // Lifecycle events DevLake does not model: draft/ready, auto-merge, merge queue in/out.
  const delEv = db.prepare("DELETE FROM pr_events WHERE repo = ? AND number = ?");
  const upEv = db.prepare("INSERT OR IGNORE INTO pr_events(repo,number,kind,at,detail) VALUES (?,?,?,?,?)");
  let cursor: string | null = null, total = 0;
  for (;;) {
    const page = (await graphql({ owner, name, cursor }, log)).data.repository.pullRequests;
    let older = false;
    db.exec("BEGIN");
    for (const pr of page.nodes) {
      if (pr.createdAt < since) { older = true; continue; }
      const body: string = pr.body ?? "";
      const tier = body.match(/Review tier:\s*\**\s*([DNS])\b/i)?.[1]?.toUpperCase() ?? null;
      const executor = body.match(/Executor:\s*\**\s*(Codex|Claude|Nico|Juanito|External|Devin|Grok)/i)?.[1] ?? null;
      const issue = body.match(/Primary issue:\s*(#\d+|LIC-\d+)/i)?.[1] ?? null;
      const rounds = new Set<string>();
      for (const c of pr.commits.nodes) {
        for (const m of (c.commit.messageBody ?? "").matchAll(/codex-review-round-(\d+)/g)) rounds.add(m[1]);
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
  log(`[github] ${total} PRs since ${since}`);
}
