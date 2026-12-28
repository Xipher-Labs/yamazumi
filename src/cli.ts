#!/usr/bin/env node
import { parseArgs } from "node:util";
import { homedir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { openDb } from "./db.ts";
import { collectClaude } from "./collectors/claude.ts";
import { collectCodex } from "./collectors/codex.ts";
import { collectGithub } from "./collectors/github.ts";
import { collectOrca } from "./collectors/orca.ts";
import { collectOtel } from "./collectors/otel.ts";
import { collectAgentsview } from "./collectors/agentsview.ts";
import { collectBilling, collectCi } from "./collectors/ci.ts";
import { snapshotRunners, watchRunners } from "./collectors/runners.ts";
import { collectCodexState } from "./collectors/codex-state.ts";
import { attribute } from "./attribute.ts";
import { report } from "./report.ts";
import { exportDevlake } from "./export-devlake.ts";
import { compare, cutAfterPrs } from "./compare.ts";
import { changesCsv, exportChanges } from "./export-changes.ts";
import { serveLocalUi, uiRows } from "./ui.ts";
import { exploreData, exploreHtml } from "./explore-html.ts";
import { htmlReport, printPdf } from "./report-html.ts";
import { resolve } from "node:path";
import { checksMarkdown, runChecks } from "./checks.ts";
import { serveMcp } from "./mcp.ts";
import { buildDemo, DEMO_REPO } from "./demo.ts";
import { exportDataroom } from "./dataroom.ts";
import { ciCost, ciCostMarkdown } from "./ci-cost.ts";
import { fleetSavings, ciSavingsMarkdown } from "./ci-savings.ts";
import { ciCapacity, ciCapacityMarkdown } from "./ci-capacity.ts";
import { summarizeTelemetry } from "./telemetry.ts";
import { economics, marginal, parseEconomicsInput } from "./economics.ts";
import { checkpoint, replayCheckpoint } from "./snapshot.ts";
import { halfMonthsBack, monthRows, monthsBack, monthsMarkdown, periodRows, spansBack } from "./months.ts";
import { queueHealth, queueMarkdown } from "./queue.ts";
import { detect, initReport, loadConfig, writeConfig } from "./setup.ts";
import { outcomes, sumOf } from "./outcomes.ts";
import { alertText, DEFAULT_RULES, evaluate, metricsFor, sendWebhook, type AlertConfig } from "./alerts.ts";
import { explainChange, explainMarkdown, weeklyPercentiles } from "./explain.ts";
import { breakdownTable, changeDetails, topChanges, type Teams } from "./breakdown.ts";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { platform } from "node:os";
import { addMember, loadAgentConfig, pushToHub, saveAgentConfig, serveHub } from "./team.ts";

const daysAgo = (n: number) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    db: { type: "string", default: join(homedir(), ".local/share/yamazumi/metrics.db") },
    repo: { type: "string" },
    since: { type: "string", default: daysAgo(90) },
    "claude-root": { type: "string", multiple: true },
    "codex-root": { type: "string", multiple: true },
    "codex-home": { type: "string", multiple: true },    // Codex homes to read state_<n>.sqlite from (default ~/.codex, $CODEX_HOME)
    "codex-state": { type: "boolean", default: true },   // collect: recover Codex threads whose rollout files are gone (--no-codex-state)
    "github-db": { type: "string" },
    from: { type: "string", default: daysAgo(30) },
    to: { type: "string", default: daysAgo(-1) }, // exclusive-friendly: tomorrow
    prices: { type: "string", default: new URL("../config/prices.json", import.meta.url).pathname },
    out: { type: "string" },
    scope: { type: "string" },
    "cohort-from": { type: "string" },
    shard: { type: "string", default: "0/1" },
    "files-since": { type: "string" },
    "devlake-env": { type: "string", default: new URL("../deploy/.env", import.meta.url).pathname },
    collector: { type: "string", default: "auto" }, // auto | agentsview | native (Yamazumi parsers)
    "agentsview-db": { type: "string", default: join(homedir(), ".agentsview/sessions.db") },
    "otel-dir": { type: "string", default: join(homedir(), ".local/share/yamazumi/otel") },
    hub: { type: "string" },
    token: { type: "string" },
    days: { type: "string", default: "3" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8787" },
    members: { type: "string", default: join(homedir(), ".local/share/yamazumi/hub-members.json") },
    "agent-config": { type: "string", default: join(homedir(), ".config/yamazumi/agent.json") },
    "ci-since": { type: "string" },                  // default: 30 days ago
    "ci-job-sample": { type: "string", default: "10" }, // fetch jobs for 1 run in N
    every: { type: "string", default: "60" },
    months: { type: "string", default: "3" },
    "half-months": { type: "boolean", default: false }, // `months --half-months`: 1st–15th and 16th–end
    "by-days": { type: "string" },                       // `months --by-days 15`: periods of N days instead of calendar months (--months = how many)             // `months`: how many calendar months, the current one to date             // watch:runners interval, seconds
    "ci-fleet": { type: "string", default: join(homedir(), ".config/yamazumi/ci-fleet.json") }, // self-hosted fleet cost periods
    format: { type: "string", default: "csv" },       // export:changes: csv | json
    html: { type: "string" },                           // report: write the print-ready HTML report here
    pdf: { type: "string" },                            // report: also print it to PDF (needs Chrome/Chromium/Edge)
    interactive: { type: "string" },                    // report: write the interactive HTML report here (months, weeks, rules, changes)
    anonymous: { type: "boolean", default: false },     // report --interactive: leave out repository, PR numbers, titles, areas and executors
    title: { type: "string" },
    pr: { type: "string" },                             // explain: pull request number                          // report: cover title
    by: { type: "string", default: "tier,executor,size" }, // breakdown: comma list of dimensions
    teams: { type: "string", default: join(homedir(), ".config/yamazumi/teams.json") }, // breakdown: team mapping       // export:changes: csv | json
    revision: { type: "string" },
    checkpoint: { type: "string" },                      // replay: checkpoint directory
    economics: { type: "string" },
    telemetry: { type: "string" },
    "as-of": { type: "string" },
    "window-days": { type: "string", default: "30" },  // observation window before a merged change counts as kept
    cut: { type: "string" },                            // compare: ISO time of the change
    "cut-after-prs": { type: "string" },                // compare: cut at the last merge of these PRs (comma list)
    "span-hours": { type: "string", default: "24" },    // compare: window length on each side
    base: { type: "string" },                           // compare: merge target (default: config.base, else the most common PR base_ref)
    reserve: { type: "string", default: "1500" },       // leave this much GitHub quota untouched
    "dataroom-dir": { type: "string" },
    alerts: { type: "string", default: join(homedir(), ".config/yamazumi/alerts.json") }, // alert rules and optional webhook
    serve: { type: "boolean", default: true },          // up: keep a local dashboard open after collecting (--no-serve to exit)
    open: { type: "boolean", default: true },           // up/ui: open the browser (--no-open)
    refresh: { type: "string", default: "30" },         // up: re-collect every N minutes while serving (0 = never)
    send: { type: "boolean", default: false },          // alerts: post to the configured webhook                // hub: write each closed month's data-room bundle here
    "orca-dir": { type: "string", default: join(homedir(), "Library/Application Support/orca") },
  },
});

// Expected problems (missing setup, bad input) print one line; bugs keep their stack trace.
process.on("uncaughtException", (e: any) => {
  if (e?.name === "Error" && /^(No attribution yet|usage:|--repo|not merged yet|cut )/.test(e.message)) { console.error(e.message); process.exit(1); }
  throw e;
});

// CI fleet periods (fixed self-hosted cost) and runner classes (vCPUs, hosted per-minute price)
const ciCfg: { periods?: any[]; classes?: any[]; hosts?: any[]; requests?: any[]; exclude_jobs?: string[] } = existsSync(values["ci-fleet"]!) ? JSON.parse(readFileSync(values["ci-fleet"]!, "utf8")) : {};

// ~/.config/yamazumi/config.json (written by `yamazumi init`) supplies the default repository.
const userConfig = loadConfig();
if (!values.repo && userConfig.repo) values.repo = userConfig.repo;
if (userConfig.agentsviewDb && values["agentsview-db"] === join(homedir(), ".agentsview/sessions.db")) values["agentsview-db"] = userConfig.agentsviewDb;
if (userConfig.db && values.db === join(homedir(), ".local/share/yamazumi/metrics.db")) values.db = userConfig.db;

// The demo company has its own synthetic fleet, so its CI cost pages show something.
if (values.repo === DEMO_REPO) { // never the user's real fleet
  ciCfg.periods = [{ from: "2020-01-01", usd_month: 250, vcpus: 8, note: "synthetic demo fleet" }];
  ciCfg.classes = [{ match: "self-hosted", vcpus: 2, note: "synthetic" }];
  ciCfg.hosts = ciCfg.requests = ciCfg.exclude_jobs = undefined;
}

const cmd = positionals[0];
const sub = positionals[1];
const cli = new URL(import.meta.url).pathname;
if (!cmd) {
  console.error(`usage:
  yamazumi collect | collect:{local,agentsview,codex-state,otel,orca,github,ci,runners,billing} | watch:runners [--every 60] | attribute | report | compare --cut ISO | export:changes [--as-of ISO] | breakdown --by tier,area | explain --pr N | check | alerts [--send] | snapshot --out DIR --revision SHA | replay --checkpoint DIR | economics [--economics FILE] | ci-telemetry --telemetry FILE | ci-cost | ci-capacity | months [--months 3] [--by-days 15 | --half-months] | queue | export:dataroom --out DIR | ui | export:devlake --repo owner/name
  yamazumi agent install --hub URL --token T --repo owner/name [--collector agentsview]
  yamazumi agent run|push --repo owner/name
  yamazumi hub serve [--repo owner/name] [--host 127.0.0.1 --port 8787] [--dataroom-dir DIR]
  yamazumi hub add-member <name>
  yamazumi init                               detect repo, GitHub access and agent logs
  yamazumi up                                 collect, attribute, check and write the report
  yamazumi demo                               synthetic ledger (another-boring-company/checkout) to try everything
  yamazumi mcp [--repo owner/name]            MCP server over stdio for Claude Code, Codex, Cursor`);
  process.exit(1);
}

// ------------------------------------------------------------------ setup
/** Data for the interactive report, with the rules from alerts.json when there is one. */
function explore(db: DatabaseSync, repo: string, live = false) {
  const rules = existsSync(values.alerts!) ? JSON.parse(readFileSync(values.alerts!, "utf8")).rules : undefined;
  return exploreData(db, repo, values.prices!, { months: Number(values.months), until: values.to, fleet: ciCfg.periods ?? [], classes: ciCfg.classes, savings: ciCfg, rules, title: values.title, anonymous: values.anonymous, live });
}

/** The local dashboard with the full report views, plus a browser tab when asked. */
function serveDashboard(db: DatabaseSync, repo: string) {
  const teams = existsSync(values.teams!) ? JSON.parse(readFileSync(values.teams!, "utf8")).teams ?? {} : {};
  const port = Number(values.port) === 8787 ? 8788 : Number(values.port);
  const view = (from: string, to: string) => htmlReport(db, repo, { from, to, prices: values.prices!, fleet: ciCfg.periods ?? [], classes: ciCfg.classes, hosts: ciCfg.hosts, savings: ciCfg, teams, title: values.title, dimensions: values.by!.split(","), months: Number(values.months) });
  const pdf = (html: string) => {
    const dir = mkdtempSync(join(tmpdir(), "yamazumi-")), h = join(dir, "report.html"), p = join(dir, "report.pdf");
    writeFileSync(h, html); printPdf(h, p);
    return readFileSync(p);
  };
  const server = serveLocalUi(() => uiRows(db, repo, values.prices!, { fleet: ciCfg.periods ?? [], classes: ciCfg.classes, windowDays: Number(values["window-days"]) }), values.host!, port, view, pdf,
    { data: () => explore(db, repo, true), html: exploreHtml, version: () => (db.prepare("PRAGMA data_version").get() as any).data_version }); // moves when another process commits
  if (values.open) {
    const url = `http://${values.host}:${port}/`;
    const [bin, args] = platform() === "darwin" ? ["open", [url]] : platform() === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
    server.once("listening", () => { try { execFileSync(bin as string, args as string[], { stdio: "ignore" }); } catch { /* no browser */ } });
  }
  return server;
}

if (cmd === "init") {
  const d = detect(values.repo);
  if (d.repo) writeConfig(d.config);
  console.log(initReport(d));
  if (!d.repo) process.exit(1);
} else
// ------------------------------------------------------------------ synthetic demo ledger
if (cmd === "demo") {
  const dbPath = values.db === join(homedir(), ".local/share/yamazumi/metrics.db") ? join(homedir(), ".local/share/yamazumi/demo.db") : values.db!;
  const r = buildDemo(openDb(dbPath));
  console.error(`[demo] ${r.prs} PRs, ${r.calls} agent calls and ${r.runs} CI runs for ${r.repo} in ${dbPath}`);
  console.error(`[demo] try: yamazumi report --db ${dbPath} --repo ${DEMO_REPO} --html demo.html   |   yamazumi mcp --db ${dbPath} --repo ${DEMO_REPO}`);
} else
// ------------------------------------------------------------------ MCP server (stdio)
if (cmd === "mcp") {
  const fleet = (ciCfg.periods ?? []);
  const teams = existsSync(values.teams!) ? JSON.parse(readFileSync(values.teams!, "utf8")).teams ?? {} : {};
  serveMcp({ db: openDb(values.db!), repo: values.repo ?? process.env.YAMAZUMI_REPO, prices: values.prices!, fleet, classes: ciCfg.classes ?? [], hosts: ciCfg.hosts ?? [], savings: ciCfg, teams });
} else {
// ------------------------------------------------------------------ team mode
if (cmd === "hub" && sub === "add-member") {
  const name = positionals[2];
  if (!name) throw new Error("usage: yamazumi hub add-member <name>");
  const token = addMember(values.members!, name);
  console.log(`member ${name} added. Token (shown once):\n${token}`);
  process.exit(0);
}
if (cmd === "agent" && sub === "install") {
  // Saves hub credentials (0600) and installs a 15-minute background job (launchd/systemd).
  if (!values.hub || !values.token || !values.repo) throw new Error("usage: yamazumi agent install --hub URL --token T --repo owner/name");
  saveAgentConfig(values["agent-config"]!, { hub: values.hub, token: values.token });
  const args = [process.execPath, cli, "agent", "run", "--repo", values.repo, "--collector", values.collector!, "--agentsview-db", values["agentsview-db"]!];
  if (platform() === "darwin") {
    const plist = join(homedir(), "Library/LaunchAgents/dev.yamazumi.agent.plist");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.yamazumi.agent</string>
  <key>ProgramArguments</key><array>${args.map((a) => `<string>${a.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`).join("")}</array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>${join(homedir(), ".local/share/yamazumi/agent.log")}</string>
</dict></plist>
`;
    mkdirSync(join(homedir(), "Library/LaunchAgents"), { recursive: true });
    writeFileSync(plist, xml);
    try { execFileSync("launchctl", ["unload", plist], { stdio: "ignore" }); } catch { /* not loaded */ }
    execFileSync("launchctl", ["load", plist]);
    console.log(`installed ${plist}`);
  } else {
    const dir = join(homedir(), ".config/systemd/user");
    mkdirSync(dir, { recursive: true });
    const q = (a: string) => `"${a.replace(/(["\\])/g, "\\$1")}"`;
    writeFileSync(join(dir, "yamazumi-agent.service"), `[Unit]\nDescription=Yamazumi agent push\n\n[Service]\nType=oneshot\nExecStart=${args.map(q).join(" ")}\n`);
    writeFileSync(join(dir, "yamazumi-agent.timer"), `[Unit]\nDescription=Yamazumi agent push every 15 minutes\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=15min\n\n[Install]\nWantedBy=timers.target\n`);
    execFileSync("systemctl", ["--user", "daemon-reload"]);
    execFileSync("systemctl", ["--user", "enable", "--now", "yamazumi-agent.timer"]);
    console.log(`installed ${dir}/yamazumi-agent.timer`);
  }
  process.exit(0);
}

if (cmd === "ci-telemetry") {
  if (!values.telemetry) throw new Error("--telemetry FILE is required");
  const rows = summarizeTelemetry(JSON.parse(readFileSync(values.telemetry, "utf8")), values.from!, values.to!);
  console.log(JSON.stringify(rows, null, 2));
  process.exit(0);
}
if (cmd === "replay") {
  if (!values.checkpoint) throw new Error("replay needs --checkpoint DIR");
  if (!values.repo) throw new Error("--repo owner/name is required");
  const replayed = await replayCheckpoint(resolve(values.checkpoint), values.repo, { from: values.from, to: values.to, asOf: values["as-of"] });
  console.log(JSON.stringify(replayed, null, 2));
  process.exit(0);
}

const db = openDb(values.db!);
if (cmd === "hub" && sub === "serve") {
  // Optional --repo: recompute attribution (and export to DevLake if configured) after pushes.
  let timer: NodeJS.Timeout | null = null;
  const recompute = () => {
    if (!values.repo) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
        await collectGithub(db, values.repo!, since, console.error, userConfig.issue_pattern);
        attribute(db, values.repo!);
        const failed = runChecks(db, values.repo!, values.prices!).filter((f) => f.kind === "invariant" && !f.ok);
        console.error(failed.length ? `[hub] attribution recomputed; ${failed.length} invariant checks FAILED: ${failed.map((f) => f.check).join("; ")}` : "[hub] pull requests refreshed, attribution recomputed, checks passed");
      } catch (e) { console.error("[hub] recompute failed", e); }
    }, 60_000);
  };
  const changes = values.repo ? () => uiRows(db, values.repo!, values.prices!, { fleet: ciCfg.periods ?? [], classes: ciCfg.classes, windowDays: Number(values["window-days"]) }) : undefined;
  serveHub(db, values.members!, values.host!, Number(values.port), recompute, changes);
  // Daily alerts to the configured webhook (only when ~/.config/yamazumi/alerts.json has one).
  const alertCfg: AlertConfig = existsSync(values.alerts!) ? JSON.parse(readFileSync(values.alerts!, "utf8")) : {};
  if (alertCfg.webhook && values.repo) {
    const daily = async () => {
      try {
        const days = alertCfg.days ?? 7, to = new Date(Date.now() + 864e5).toISOString().slice(0, 10), from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
        const found = evaluate(metricsFor(db, values.repo!, values.prices!, from, to, { fleet: ciCfg.periods ?? [], classes: ciCfg.classes }), alertCfg.rules ?? DEFAULT_RULES);
        if (found.length) await sendWebhook(alertCfg.webhook!, alertText(values.repo!, from, to, found));
      } catch (e) { console.error("[hub] alerts failed", (e as Error).message); }
    };
    setInterval(daily, 24 * 3600e3);
  }
  // Monthly data-room bundles: after a month closes, export it once into <dataroom-dir>/YYYY-MM.
  if (values["dataroom-dir"] && values.repo) {
    const monthly = () => {
      const now = new Date(), from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
      const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
      const dir = join(values["dataroom-dir"]!, from.slice(0, 7));
      if (existsSync(join(dir, "MANIFEST.json"))) return;
      try {
        const teams = existsSync(values.teams!) ? JSON.parse(readFileSync(values.teams!, "utf8")).teams ?? {} : {};
        exportDataroom(db, values.repo!, { out: dir, from, to, prices: values.prices!, fleet: ciCfg.periods ?? [], classes: ciCfg.classes, hosts: ciCfg.hosts, savings: ciCfg, teams, title: values.title });
        console.error(`[hub] data-room bundle for ${from.slice(0, 7)} written to ${dir}`);
      } catch (e) { console.error("[hub] data-room export failed", (e as Error).message); }
    };
    setTimeout(monthly, 120_000);
    setInterval(monthly, 6 * 3600e3);
  }
} else {
const repo = values.repo;
if (!repo) throw new Error("--repo owner/name is required");
const agentRun = cmd === "agent" && sub === "run";
// auto: agentsview when its archive exists (more agents, verified identical token counts),
// otherwise Yamazumi's own Claude Code / Codex parsers.
if (values.collector === "auto") values.collector = existsSync(values["agentsview-db"]!) ? "agentsview" : "native";
const up = cmd === "up";
const collectAll = cmd === "collect" || agentRun || up;

if (cmd === "collect:agentsview" || (collectAll && values.collector === "agentsview")) {
  collectAgentsview(db, values["agentsview-db"]!, repo);
}
if (cmd === "collect:local" || (collectAll && values.collector === "native")) {
  const claudeRoots = values["claude-root"] ?? [join(homedir(), ".claude/projects")];
  const codexRoots = values["codex-root"] ?? [join(homedir(), ".codex/sessions")];
  const [k, nShards] = values.shard!.split("/").map(Number);
  const sel = { k, n: nShards, since: values["files-since"] ? Date.parse(values["files-since"]) : 0 };
  await collectClaude(db, claudeRoots.filter(existsSync), repo, console.error, sel);
  await collectCodex(db, codexRoots.filter(existsSync), repo, console.error, sel);
}
// Codex threads whose rollout files were cleaned up, from Codex's state database (estimates).
if (cmd === "collect:codex-state" || (collectAll && values["codex-state"])) {
  const homes = [...(values["codex-home"] ?? []), process.env.CODEX_HOME ?? "", join(homedir(), ".codex"), ...(values["codex-root"] ?? []).map((r) => dirname(r))].filter(Boolean);
  collectCodexState(db, homes, repo);
}
if (collectAll || cmd === "collect:otel") {
  await collectOtel(db, values["otel-dir"]!);
}
if (collectAll || cmd === "collect:orca") {
  collectOrca(db, values["orca-dir"]!, console.error, userConfig.issue_pattern);
}
if (cmd === "collect" || up || cmd === "collect:github") {
  await collectGithub(db, repo, values.since!, console.error, userConfig.issue_pattern);
}
if (cmd === "collect" || up || cmd === "collect:ci") {
  const since = values["ci-since"] ?? new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);
  await collectCi(db, repo, { since, jobSample: up ? Math.max(Number(values["ci-job-sample"]), 25) : Number(values["ci-job-sample"]), reserve: Number(values.reserve) });
}
if (cmd === "collect" || up || cmd === "collect:runners") {
  await snapshotRunners(db, repo);
}
if (cmd === "watch:runners") {
  console.error(`[runners] snapshot every ${values.every}s; Ctrl-C to stop`);
  await watchRunners(db, repo, Number(values.every));
}
if (cmd === "collect" || up || cmd === "collect:billing") {
  await collectBilling(db, repo);
}
if (cmd === "attribute" || cmd === "report") {
  if (values["github-db"]) {
    db.exec(`ATTACH '${values["github-db"]}' AS gh; INSERT OR REPLACE INTO prs SELECT * FROM gh.prs; DETACH gh;`);
  }
  if (cmd === "attribute") {
    attribute(db, repo);
    const failed = runChecks(db, repo, values.prices!).filter((f) => !f.ok);
    for (const f of failed) console.error(`[check] ${f.kind === "invariant" ? "FAIL" : "review"}: ${f.check} — ${f.detail}`);
    if (!failed.length) console.error("[check] all attribution checks passed");
  }
  else if (values.interactive) {
    writeFileSync(resolve(values.interactive), exploreHtml(explore(db, repo)));
    console.error(`[report] ${resolve(values.interactive)}`);
    if (values.html || values.pdf) console.error("[report] --interactive writes only the interactive report; run again with --html or --pdf for the print one");
  }
  else if (values.html || values.pdf) {
    const fleet = (ciCfg.periods ?? []);
    const teams = existsSync(values.teams!) ? JSON.parse(readFileSync(values.teams!, "utf8")).teams ?? {} : {};
    const htmlPath = resolve(values.html ?? values.pdf!.replace(/\.pdf$/i, "") + ".html");
    writeFileSync(htmlPath, htmlReport(db, repo, { from: values.from!, to: values.to!, prices: values.prices!, fleet, classes: ciCfg.classes, hosts: ciCfg.hosts, savings: ciCfg, teams, title: values.title, dimensions: values.by!.split(","), months: Number(values.months) }));
    console.error(`[report] ${htmlPath}`);
    if (values.pdf) { printPdf(htmlPath, resolve(values.pdf)); console.error(`[report] ${resolve(values.pdf)}`); }
  } else {
    const md = report(db, repo, values.from!, values.to!, values.prices!, values.scope, values["cohort-from"], (ciCfg.periods ?? []));
    if (values.out) writeFileSync(values.out, md);
    console.log(md);
  }
}
if (cmd === "export:changes") {
  const rows = exportChanges(db, repo, values.prices!, { from: values.from, to: values.to, asOf: values["as-of"], windowDays: Number(values["window-days"]) });
  const body = values.format === "json" ? JSON.stringify(rows, null, 2) + "\n" : changesCsv(rows);
  if (values.out) writeFileSync(values.out, body); else process.stdout.write(body);
}
if (cmd === "breakdown") {
  const fleet = (ciCfg.periods ?? []);
  const teams: Teams = existsSync(values.teams!) ? JSON.parse(readFileSync(values.teams!, "utf8")).teams ?? {} : {};
  const changes = changeDetails(db, repo, values.prices!, { from: values.from, to: values.to, windowDays: Number(values["window-days"]), fleet, classes: ciCfg.classes });
  const out = [`# Cost per change, ${values.from} to ${values.to}`, "",
    "Agent USD is API-equivalent (direct + allocated coordination). Confident attribution is the share from branch, dispatch or worktree evidence; the rest comes from session matches or allocated coordination.", ""];
  for (const by of values.by!.split(",")) out.push(`## By ${by}`, "", breakdownTable(changes, by, teams), "");
  const money = (x: number) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  out.push("## Cost per merged change by week (percentiles)", "", "| Week | Merged | P50 | P90 | P99 | Max |", "|---|---|---|---|---|---|",
    ...weeklyPercentiles(changes).map((w) => `| ${w.week} | ${w.n} | ${money(w.p50)} | ${money(w.p90)} | ${money(w.p99)} | ${money(w.max)} |`), "");
  out.push("## Most expensive changes", "", topChanges(changes), "", "Run `yamazumi explain --pr <number>` for why a change cost what it cost.", "");
  const md = out.join("\n");
  if (values.out) writeFileSync(values.out, md); else console.log(md);
}
if (cmd === "export:dataroom") {
  if (!values.out) throw new Error("usage: yamazumi export:dataroom --repo owner/name --out <dir> [--from --to --title]");
  const fleet = (ciCfg.periods ?? []);
  const teams = existsSync(values.teams!) ? JSON.parse(readFileSync(values.teams!, "utf8")).teams ?? {} : {};
  const r = exportDataroom(db, repo, { out: resolve(values.out), from: values.from!, to: values.to!, prices: values.prices!, fleet, classes: ciCfg.classes, hosts: ciCfg.hosts, savings: ciCfg, teams, title: values.title, dimensions: values.by!.split(","), months: Number(values.months) });
  console.error(`[dataroom] ${r.files.length} files in ${r.out}: ${r.files.join(", ")}`);
}
if (cmd === "queue") {
  console.log(queueMarkdown(queueHealth(db, repo, values.from!, values.to!)));
}
if (cmd === "snapshot") {
  if (!values.out || !values.revision) throw new Error("snapshot needs --out NEW_DIRECTORY --revision SHA");
  await checkpoint(db, resolve(values.out), repo, values.prices!, ciCfg, values.revision);
  console.error(`[snapshot] wrote ${resolve(values.out)}`);
}
if (cmd === "economics") {
  const input = parseEconomicsInput(values.economics ? JSON.parse(readFileSync(values.economics, "utf8")) : {});
  const unpricedPrs = new Set<number>();
  const changes = changeDetails(db, repo, values.prices!, { from: values.from, to: values.to, windowDays: Number(values["window-days"]), fleet: ciCfg.periods, classes: ciCfg.classes, unpricedPrs });
  const links = new Map(Object.entries(input.changes ?? {}));
  const models = db.prepare(`SELECT pr_number, count(DISTINCT model) k, min(model) model
    FROM llm_calls JOIN call_attr USING(tool,call_id) WHERE pr_number IS NOT NULL
    AND rule IN ('1-branch','2-orca-dispatch','3-worktree','4-session') GROUP BY pr_number`);
  for (const row of models.iterate()) {
    const id = String(row.pr_number);
    links.set(id, { model: row.k === 1 ? row.model : row.k ? "(mixed)" : null, ...(links.get(id) as object) });
  }
  const result = economics(changes, { ...input, changes: Object.fromEntries(links) }, unpricedPrs);
  const json = JSON.stringify({ repo, from: values.from, to: values.to, ...result, marginal: marginal(input.windows ?? []) }, null, 2);
  if (values.out) writeFileSync(values.out, json); else console.log(json);
}
if (cmd === "ci-cost") {
  console.log(ciCostMarkdown(ciCost(db, repo, values.from!, values.to!, ciCfg)));
  console.log("\n## Self-hosted capacity\n\n" + ciCapacityMarkdown(ciCapacity(db, repo, values.from!, values.to!, ciCfg)));
}
if (cmd === "ci-savings") {
  const reports = fleetSavings(db, repo, values.from!, values.to!, ciCfg);
  if (!reports.length) console.log(ciSavingsMarkdown(null));
  for (const {host,result} of reports) console.log(result ? ciSavingsMarkdown(result) : host + ": missing price, capacity or observed jobs.");
}
if (cmd === "months") {
  const periods = values["half-months"] ? halfMonthsBack(Number(values.months)) : values["by-days"] ? spansBack(Number(values["by-days"]), Number(values.months)) : null;
  console.log(monthsMarkdown(periods ? periodRows(db, repo, values.prices!, periods, { fleet: ciCfg.periods ?? [], classes: ciCfg.classes }) : monthRows(db, repo, values.prices!, monthsBack(Number(values.months)), { fleet: ciCfg.periods ?? [], classes: ciCfg.classes })));
}
if (cmd === "ci-capacity") {
  console.log(ciCapacityMarkdown(ciCapacity(db, repo, values.from!, values.to!, ciCfg)));
}
if (cmd === "alerts") {
  const cfg: AlertConfig = existsSync(values.alerts!) ? JSON.parse(readFileSync(values.alerts!, "utf8")) : {};
  const days = cfg.days ?? 7, to = new Date(Date.now() + 864e5).toISOString().slice(0, 10), from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const values_ = metricsFor(db, repo, values.prices!, from, to, { fleet: ciCfg.periods ?? [], classes: ciCfg.classes });
  const found = evaluate(values_, cfg.rules ?? DEFAULT_RULES);
  const text = alertText(repo, from, to, found);
  console.log(text);
  if (values.send && cfg.webhook && found.length) { await sendWebhook(cfg.webhook, text); console.error("[alerts] sent to the webhook"); }
  if (found.length) process.exitCode = 3;
}
if (cmd === "export:trend") {
  const { monthlyTrend } = await import("./dataroom.ts");
  const csv = monthlyTrend(db, repo, values.prices!, { fleet: ciCfg.periods ?? [], classes: ciCfg.classes });
  if (values.out) writeFileSync(values.out, csv); else process.stdout.write(csv);
}
if (cmd === "check") {
  const findings = runChecks(db, repo, values.prices!);
  console.log(checksMarkdown(findings));
  if (findings.some((f) => f.kind === "invariant" && !f.ok)) process.exit(2);
}
if (up) {
  attribute(db, repo);
  const findings = runChecks(db, repo, values.prices!);
  const out = resolve(values.html ?? "yamazumi-report.html");
  const teams = existsSync(values.teams!) ? JSON.parse(readFileSync(values.teams!, "utf8")).teams ?? {} : {};
  writeFileSync(out, htmlReport(db, repo, { from: values.from!, to: values.to!, prices: values.prices!, fleet: ciCfg.periods ?? [], classes: ciCfg.classes, hosts: ciCfg.hosts, savings: ciCfg, teams, title: values.title, dimensions: values.by!.split(","), months: Number(values.months) }));
  const o = outcomes(db, repo, values.prices!, values.from!, values.to!);
  const merged = sumOf(o, ":merged");
  const top = changeDetails(db, repo, values.prices!, { from: values.from, to: values.to, fleet: ciCfg.periods ?? [], classes: ciCfg.classes })
    .filter((c) => c.status !== "discarded").sort((a, b) => b.agent_usd - a.agent_usd).slice(0, 3);
  const usd = (x: number) => "USD " + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const failed = findings.filter((f) => f.kind === "invariant" && !f.ok);
  console.log([``, `${repo}, ${values.from} to ${values.to}`,
    `  Agent spend        ${usd(o.total)} (API-equivalent) for ${o.merged} merged PRs`,
    `  Per merged change  ${o.merged ? usd(o.total / o.merged) : "–"}`,
    `  Did not merge      ${o.total ? ((100 * (o.total - merged)) / o.total).toFixed(1) : "0"}% of spend (open, closed, reverted, no PR)`,
    `  Most expensive     ${top.map((c) => `#${c.number} ${usd(c.agent_usd)}`).join(" · ") || "–"}`,
    `  Checks             ${failed.length ? `${failed.length} invariant(s) FAILED: ${failed.map((f) => f.check).join("; ")}` : "all invariants passed"}`,
    ``, `Report: ${out}`, values.serve ? `Dashboard: http://${values.host}:${Number(values.port) === 8787 ? 8788 : Number(values.port)}/ (full report at /report, Ctrl-C to stop)` : `Next: yamazumi ui · yamazumi explain --pr <number> · yamazumi mcp`].join("\n"));
  if (values.serve) {
    serveDashboard(db, repo);
    // While the dashboard is open: runner snapshots every minute (exact self-hosted sizing) and
    // a fresh collection every --refresh minutes, in a child process so the server stays responsive.
    setInterval(() => { snapshotRunners(db, repo, () => {}).catch(() => {}); }, 60_000);
    const every = Number(values.refresh);
    let busy = false;
    if (every > 0) setInterval(async () => {
      if (busy) return; // the last collection is still running
      busy = true;
      const run = (c: string) => promisify(execFile)(process.execPath, [process.argv[1], c, "--repo", repo, "--db", values.db!], { maxBuffer: 64e6 });
      try { await run("collect"); await run("attribute"); console.error(`[up] refreshed ${new Date().toISOString().slice(11, 16)} UTC`); }
      catch (e) { console.error(`[up] refresh failed: ${(e as Error).message.slice(0, 120)}`); }
      busy = false;
    }, every * 60_000);
  }
}
if (cmd === "explain") {
  if (!values.pr) throw new Error("usage: yamazumi explain --repo owner/name --pr <number>");
  console.log(explainMarkdown(explainChange(db, repo, Number(values.pr), values.prices!, ciCfg)));
}
if (cmd === "ui") {
  serveDashboard(db, repo);
}
if (cmd === "compare") {
  const cut = values.cut ?? (values["cut-after-prs"] ? cutAfterPrs(db, repo, values["cut-after-prs"].split(",").map(Number)) : undefined);
  if (!cut) throw new Error("usage: yamazumi compare --repo owner/name (--cut 2026-12-20T10:15:00Z | --cut-after-prs 1,2,3) [--span-hours 24] [--base main]");
  console.log(compare(db, repo, cut, Number(values["span-hours"]), values.base ?? userConfig.base));
}
if (cmd === "export:devlake") {
  await exportDevlake(db, repo, values.prices!, values["devlake-env"]!);
}
if (agentRun || (cmd === "agent" && sub === "push")) {
  const cfg = values.hub && values.token ? { hub: values.hub, token: values.token } : loadAgentConfig(values["agent-config"]!);
  await pushToHub(db, cfg.hub, cfg.token, Number(values.days));
}
}
}
