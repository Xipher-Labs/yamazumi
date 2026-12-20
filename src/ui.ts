// Serves the self-contained web reports (web/Yamazumi.html) with real change rows injected
// through the page's `window.yzSource` hook. Without rows the page runs its synthetic demo.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { ChangeRow } from "./export-changes.ts";
import type { DatabaseSync } from "node:sqlite";
import { changeDetails } from "./breakdown.ts";
import { explainChange } from "./explain.ts";
import type { FleetPeriod } from "./report.ts";
import type { RunnerClass } from "./ci-cost.ts";

export type UiRow = ChangeRow & { tier?: string; area?: string; executor?: string; title?: string; why?: string };

/** Change rows for the web reports, with tier, area, executor, title and, for the costliest
 *  changes, a short "why" from explain. */
export function uiRows(db: DatabaseSync, repo: string, prices: string, o: { fleet?: FleetPeriod[]; classes?: RunnerClass[]; windowDays?: number; explainTop?: number } = {}): UiRow[] {
  const details = changeDetails(db, repo, prices, { fleet: o.fleet, classes: o.classes, windowDays: o.windowDays });
  const titles = new Map((db.prepare("SELECT number, title FROM prs WHERE repo=?").all(repo) as any[]).map((p) => [p.number, String(p.title ?? "")]));
  const top = new Set([...details].sort((a, b) => b.agent_usd - a.agent_usd).slice(0, o.explainTop ?? 40).map((c) => c.number));
  return details.map((c) => {
    let why: string | undefined;
    if (top.has(c.number)) { try { why = explainChange(db, repo, c.number, prices).drivers.map((d) => d.replace(/:.*$/, "").replace(/\.$/, "")).join("; "); } catch { /* no detail */ } }
    const row: UiRow = { id: c.id, date: c.date, repo: c.repo, direct_usd: c.direct_usd, coordination_usd: c.coordination_usd, tokens: c.tokens, minutes: c.minutes, status: c.status };
    if (c.tier) row.tier = c.tier;
    const area = c.labels.find((l) => l.startsWith("area:"));
    if (area) row.area = area.slice(5);
    if (c.executor) row.executor = c.executor;
    const title = titles.get(c.number)?.replace(/^\[[A-Z]+\]\s*-[A-Z-]+-\s*/, "");
    if (title) row.title = title;
    if (why) row.why = why;
    return row;
  });
}

const WEB = new URL("../web/", import.meta.url).pathname;

export function uiHtml(): string {
  const built = WEB + "Yamazumi.html";
  if (!existsSync(built)) execFileSync(process.execPath, ["build.cjs"], { cwd: WEB, stdio: "inherit" });
  return readFileSync(built, "utf8");
}

/** Inject rows before any page script runs. `<` is escaped so the JSON cannot close the tag. */
export function withSource(html: string, rows: UiRow[], asOf: string): string {
  const json = JSON.stringify({ rows, asOf, demo: false }).replace(/</g, "\\u003c");
  return html.replace(/<head([^>]*)>/i, (m) => `${m}<script>window.yzSource=${json}</script>`);
}

/** Local, single-user view: binds to loopback only and needs no token. */
export function serveLocalUi(rows: () => UiRow[], host: string, port: number) {
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("the local UI binds to loopback only; use `hub serve` for a team");
  const page = uiHtml();
  const server = createServer((req, res) => {
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    if (req.url === "/" || req.url === "/app") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      let data: UiRow[] = [];
      try { data = rows(); } catch (e) { console.error(`[ui] ${(e as Error).message} Showing the demo.`); }
      res.end(data.length ? withSource(page, data, new Date().toISOString().slice(0, 10)) : page);
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(port, host, () => console.error(`[ui] http://${host}:${port}/`));
  return server;
}
