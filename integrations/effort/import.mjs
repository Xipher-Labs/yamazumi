// Convert local exports to an effort cohort. Never infer issue IDs from free text.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function requireField(ok, name) {
  if (!ok) throw new Error("Invalid export: " + name);
}
function id(value) {
  requireField((typeof value === "string" && value.trim() === value && value.length > 0)
    || (Number.isSafeInteger(value) && value > 0), "identifier");
  return String(value);
}
function utc(value) {
  requireField(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value), "timestamp with zone");
  const [y,m,d] = value.slice(0,10).split("-").map(Number);
  requireField(new Date(Date.UTC(y,m-1,d)).toISOString().startsWith(value.slice(0,10))
    && Number(value.slice(11,13)) < 24 && Number.isFinite(Date.parse(value)), "calendar date");
  return new Date(value).toISOString();
}

export function convert({repository, tasks, deploymentEvents, links, clockify = [], toggl = []}) {
  requireField(typeof repository === "string" && /^[^/\s]+\/[^/\s]+$/.test(repository), "repository");
  const deployments = new Map();
  for (const event of deploymentEvents) {
    const d = event.deployment, status = event.deployment_status;
    requireField(event.repository?.full_name === repository && d && status, "deployment repository");
    const key = id(d.id);
    requireField(!deployments.has(key), "supply only the latest status per deployment");
    requireField(typeof status.state === "string" && typeof d.sha === "string" && /^[a-f0-9]{40}$/i.test(d.sha), "deployment status and SHA");
    deployments.set(key, { sha:d.sha, ok:d.environment === "production" && status.state === "success"
      && (status.environment == null || status.environment === "production") });
  }
  const known = new Set();
  const cohort = tasks.map(t => {
    const task = id(t.id);
    requireField(!known.has(task), "duplicate task");
    known.add(task);
    const row = {id:task, team:id(t.team), timeComplete:t.timeComplete, reverted:t.reverted};
    requireField(typeof t.timeComplete === "boolean" && (t.reverted === undefined || typeof t.reverted === "boolean"), "coverage and reversal flags");
    if (t.deploymentId == null) return row;
    const deployment = deployments.get(id(t.deploymentId));
    requireField(deployment, "missing deployment event");
    if (deployment.ok) {
      row.deployment = repository + "/deployments/" + id(t.deploymentId);
      if (t.accepted?.sha === deployment.sha) row.acceptance = id(t.accepted.ref);
    }
    return row;
  });
  const entries = [], used = new Set();
  for (const [provider,rows] of [["clockify",clockify],["toggl",toggl]]) {
    for (const r of rows) {
      const key = provider + ":" + id(r.id);
      const link = links[key];
      requireField(link && known.has(link.task) && !used.has(key), "duplicate or unmapped time entry");
      used.add(key);
      const start = utc(provider === "clockify" ? r.timeInterval?.start : r.start);
      const end = utc(provider === "clockify" ? r.timeInterval?.end : r.stop);
      requireField(start < end, "time range");
      entries.push({task:link.task, person:id(link.person), start, end});
    }
  }
  requireField(Object.keys(links).length === used.size, "missing time records");
  return {tasks:cohort,entries};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw Error("usage: node integrations/effort/import.mjs export.json new-cohort.json");
  let data;
  try {data = JSON.parse(readFileSync(input,"utf8"));} catch {throw Error("Cannot read export JSON");}
  writeFileSync(output,JSON.stringify(convert(data),null,2)+"\n",{flag:"wx",mode:0o600});
}
