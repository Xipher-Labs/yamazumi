// Local, one immutable export per cohort. No employee directory or identity in output.
type Task = {
  id: string; team: string; deployment?: string; acceptance?: string;
  reverted?: boolean; timeComplete: boolean;
};
type Entry = { task: string; person: string; start: string; end: string };
type Cohort = { tasks: Task[]; entries: Entry[] };

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error("Invalid effort export: " + label);
}
function key(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.trim() === v && v.length <= 256;
}
function timestamp(v: string) {
  check(key(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v), "UTC timestamp");
  const ms = Date.parse(v);
  const expected = v.includes(".") ? v : v.slice(0, -1) + ".000Z";
  check(Number.isFinite(ms) && new Date(ms).toISOString() === expected, "calendar date");
  return ms;
}

export function effort(input: unknown, self?: string) {
  const data = input as Cohort;
  check(data && Array.isArray(data.tasks) && Array.isArray(data.entries), "tasks and entries");
  if (self !== undefined) check(key(self), "personal alias");
  const tasks = new Map<string, Task>();
  for (const t of data.tasks) {
    check(t && key(t.id) && key(t.team) && !tasks.has(t.id), "unique task and owner team");
    check(typeof t.timeComplete === "boolean" && (t.reverted === undefined || typeof t.reverted === "boolean"), "coverage or reversal flag");
    for (const ref of [t.deployment,t.acceptance]) check(ref === undefined || key(ref), "evidence reference");
    tasks.set(t.id,t);
  }
  const events = data.entries.map(e => {
    check(e && tasks.has(e.task) && key(e.person), "unknown task or person");
    const start = timestamp(e.start), end = timestamp(e.end);
    check(end > start, "nonpositive interval");
    return { task:e.task, person:e.person, start, end };
  }).sort((a,b) => a.start-b.start);
  const last = new Map<string,typeof events[number]>();
  const duration = new Map<string,number>();
  const people = new Map<string,Set<string>>();
  for (const e of events) {
    const prev = last.get(e.person);
    const overlap = prev && prev.end > e.start;
    check(!overlap || prev.task === e.task, "overlap across tasks for one person");
    if (prev && prev.end >= e.end) continue;
    const delta = e.end - (overlap ? prev.end : e.start);
    last.set(e.person,e);
    if (self !== undefined && self !== e.person) continue;
    duration.set(e.task,(duration.get(e.task) ?? 0)+delta);
    const team = tasks.get(e.task)!.team;
    if (!people.has(team)) people.set(team,new Set());
    people.get(team)!.add(e.person);
  }
  function summarize(group: Task[]) {
    const verified = group.filter(t=>t.deployment && t.acceptance && !t.reverted).length;
    const incomplete = group.filter(t=>!t.timeComplete).length;
    const minutes = group.reduce((sum,t)=>sum+(duration.get(t.id)??0),0)/60000;
    return { tasks:group.length, verified, incomplete, recordedMinutes:minutes,
      humanMinutesPerVerifiedOutcome: verified && !incomplete ? minutes/verified : null };
  }
  if (self !== undefined) {
    const mine = data.tasks.filter(t=>duration.has(t.id));
    check(mine.length, "no personal entries");
    const {tasks,verified,recordedMinutes,incomplete} = summarize(mine);
    return {scope:"personal", tasksTouched:tasks, verifiedTasksTouched:verified, recordedMinutes, incomplete};
  }
  const teams = [];
  for (const [team,members] of people) {
    if (members.size < 5) continue;
    teams.push({team,...summarize(data.tasks.filter(t=>t.team===team))});
  }
  return {scope:"teams",teams, suppressedTeams:new Set(data.tasks.map(t=>t.team)).size-teams.length};
}
