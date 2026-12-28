// `yamazumi init` and `yamazumi up`: from nothing to a first report.
//
// init  detects the repository (git remote), GitHub access (gh or GITHUB_TOKEN), agent logs
//       (agentsview, Claude Code, Codex) and writes ~/.config/yamazumi/config.json.
// up    collects, attributes, runs the checks, writes the HTML report and prints a summary.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const CONFIG_PATH = join(homedir(), ".config/yamazumi/config.json");
export type Config = { repo?: string; db?: string; collector?: "agentsview" | "native"; agentsviewDb?: string; base?: string; issue_pattern?: string };

export function loadConfig(path = CONFIG_PATH): Config {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}; } catch { return {}; }
}

const tryRun = (cmd: string, args: string[]) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 }).trim(); } catch { return null; } };

/** owner/name from a GitHub remote URL (https or ssh). */
export function repoFromRemote(url: string | null): string | null {
  const m = url?.match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

export type Detection = { label: string; ok: boolean; detail: string; fix?: string };

export function detect(repoArg?: string): { repo: string | null; checks: Detection[]; config: Config } {
  const checks: Detection[] = [];
  const node = process.versions.node.split(".").map(Number);
  checks.push({ label: "Node.js ≥ 22.18", ok: node[0] > 22 || (node[0] === 22 && node[1] >= 18), detail: process.versions.node, fix: "Install Node.js 22.18 or newer." });

  const repo = repoArg ?? repoFromRemote(tryRun("git", ["remote", "get-url", "origin"]));
  checks.push({ label: "GitHub repository", ok: !!repo, detail: repo ?? "not found", fix: "Run inside a clone with a GitHub origin, or pass --repo owner/name." });

  const gh = process.env.GITHUB_TOKEN ? "GITHUB_TOKEN" : tryRun("gh", ["auth", "status"]) !== null ? "gh CLI" : null;
  checks.push({ label: "GitHub access", ok: !!gh, detail: gh ?? "no token", fix: "Run `gh auth login` or set GITHUB_TOKEN (read access to pull requests and Actions)." });

  const agentsviewDb = join(homedir(), ".agentsview/sessions.db");
  const av = existsSync(agentsviewDb);
  checks.push({ label: "agentsview index (50+ agents)", ok: av, detail: av ? agentsviewDb : "not found",
    fix: "Optional. Install agentsview (github.com/kenn-io/agentsview) and run it once; otherwise Yamazumi reads Claude Code and Codex logs itself." });

  const claude = existsSync(join(homedir(), ".claude/projects")), codex = existsSync(join(homedir(), ".codex/sessions"));
  checks.push({ label: "Agent logs", ok: av || claude || codex, detail: [claude && "Claude Code", codex && "Codex"].filter(Boolean).join(", ") || "none",
    fix: "Run a coding agent in this repository first, or point --claude-root / --codex-root at its logs." });

  const config: Config = { repo: repo ?? undefined, db: join(homedir(), ".local/share/yamazumi/metrics.db"), collector: av ? "agentsview" : "native", agentsviewDb: av ? agentsviewDb : undefined };
  return { repo, checks, config };
}

export function writeConfig(c: Config, path = CONFIG_PATH) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(c, null, 2) + "\n");
}

export function initReport(d: ReturnType<typeof detect>, path = CONFIG_PATH): string {
  const lines = d.checks.map((c) => `${c.ok ? "  ok  " : "  --  "}${c.label}: ${c.detail}${c.ok || !c.fix ? "" : `\n        ${c.fix}`}`);
  const ready = d.checks.filter((c) => !c.label.startsWith("agentsview")).every((c) => c.ok);
  return [...lines, "", ready ? `Saved ${path}. Next: yamazumi up` : "Fix the items above, then run yamazumi init again.",
    "", "Agents can query Yamazumi over MCP:", `  claude mcp add --scope user yamazumi -- npx -y yamazumi mcp${d.repo ? ` --repo ${d.repo}` : ""}`].join("\n");
}
