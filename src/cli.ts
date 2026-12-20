#!/usr/bin/env node
import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { openDb } from "./db.ts";
import { collectClaude } from "./collectors/claude.ts";
import { collectCodex } from "./collectors/codex.ts";
import { collectGithub } from "./collectors/github.ts";
import { collectOrca } from "./collectors/orca.ts";
import { collectOtel } from "./collectors/otel.ts";
import { collectAgentsview } from "./collectors/agentsview.ts";
import { attribute } from "./attribute.ts";
import { report } from "./report.ts";
import { exportDevlake } from "./export-devlake.ts";
import { writeFileSync } from "node:fs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    db: { type: "string", default: join(homedir(), ".local/share/yamazumi/metrics.db") },
    repo: { type: "string" },
    since: { type: "string", default: "2026-08-13" },
    "claude-root": { type: "string", multiple: true },
    "codex-root": { type: "string", multiple: true },
    "github-db": { type: "string" },
    from: { type: "string", default: "2026-11-20" },
    to: { type: "string", default: "2026-12-20" },
    prices: { type: "string", default: new URL("../config/prices.json", import.meta.url).pathname },
    out: { type: "string" },
    scope: { type: "string" },
    "cohort-from": { type: "string" },
    shard: { type: "string", default: "0/1" },
    "files-since": { type: "string" },
    "devlake-env": { type: "string", default: new URL("../deploy/.env", import.meta.url).pathname },
    collector: { type: "string", default: "native" }, // native (Yamazumi parsers) | agentsview
    "agentsview-db": { type: "string", default: join(homedir(), ".agentsview/sessions.db") },
    "otel-dir": { type: "string", default: join(homedir(), ".local/share/yamazumi/otel") },
    "orca-dir": { type: "string", default: join(homedir(), "Library/Application Support/orca") },
  },
});

const cmd = positionals[0];
const db = openDb(values.db!);
const repo = values.repo;
if (!repo) throw new Error("--repo owner/name is required");

if (cmd === "collect:agentsview" || (cmd === "collect" && values.collector === "agentsview")) {
  collectAgentsview(db, values["agentsview-db"]!, repo);
}
if (cmd === "collect:local" || (cmd === "collect" && values.collector === "native")) {
  const claudeRoots = values["claude-root"] ?? [join(homedir(), ".claude/projects")];
  const codexRoots = values["codex-root"] ?? [join(homedir(), ".codex/sessions")];
  const [k, nShards] = values.shard!.split("/").map(Number);
  const sel = { k, n: nShards, since: values["files-since"] ? Date.parse(values["files-since"]) : 0 };
  await collectClaude(db, claudeRoots.filter(existsSync), repo, console.error, sel);
  await collectCodex(db, codexRoots.filter(existsSync), repo, console.error, sel);
}
if (cmd === "collect" || cmd === "collect:otel") {
  await collectOtel(db, values["otel-dir"]!);
}
if (cmd === "collect" || cmd === "collect:orca") {
  collectOrca(db, values["orca-dir"]!);
}
if (cmd === "collect" || cmd === "collect:github") {
  collectGithub(db, repo, values.since!);
}
if (cmd === "attribute" || cmd === "report") {
  if (values["github-db"]) {
    db.exec(`ATTACH '${values["github-db"]}' AS gh; INSERT OR REPLACE INTO prs SELECT * FROM gh.prs; DETACH gh;`);
  }
  if (cmd === "attribute") attribute(db, repo);
  else {
    const md = report(db, repo, values.from!, values.to!, values.prices!, values.scope, values["cohort-from"]);
    if (values.out) writeFileSync(values.out, md);
    console.log(md);
  }
}
if (cmd === "export:devlake") {
  await exportDevlake(db, repo, values.prices!, values["devlake-env"]!);
}
if (!cmd) console.error("usage: yamazumi <collect|collect:local|collect:agentsview|collect:otel|collect:orca|collect:github|attribute|report|export:devlake> --repo owner/name");
