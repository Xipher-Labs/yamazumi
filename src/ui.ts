// Serves the self-contained web reports (web/Yamazumi.html) with real change rows injected
// through the page's `window.yzSource` hook. Without rows the page runs its synthetic demo.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import type { ChangeRow } from "./export-changes.ts";
import type { DatabaseSync } from "node:sqlite";
import { changeDetails } from "./breakdown.ts";
import { explainChange } from "./explain.ts";
import type { ExploreData } from "./explore-html.ts";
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

/** A fixed link bar on the dashboard to the full report views. */
const NAV = `<nav style="position:fixed;right:16px;bottom:16px;z-index:9999;display:flex;gap:8px;font:500 13px/1 'M PLUS 1p',system-ui,sans-serif">${[["/explore", "Months and weeks"], ["/report", "Full report"], ["/report?days=90", "Last 90 days"], ["/report.pdf", "PDF"]].map(([h, t]) => `<a href="${h}" style="background:#151B46;color:#FAF9F4;padding:9px 12px;border-radius:2px;text-decoration:none">${t}</a>`).join("")}</nav>`;

export type ReportView = (from: string, to: string) => string;

/** Report window from the query: ?from=YYYY-MM-DD&to=YYYY-MM-DD, or ?days=N (default 30). */
export function reportWindow(search: URLSearchParams, now = Date.now()): { from: string; to: string } {
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const ok = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
  const to = ok(search.get("to")) ?? iso(now + 864e5);
  const days = Math.min(400, Math.max(1, Number(search.get("days")) || 30));
  return { from: ok(search.get("from")) ?? iso(Date.parse(to) - (days + 1) * 864e5), to };
}

export type Explore = { data: () => ExploreData; html: (d: ExploreData) => string; version: () => unknown };

/** Local, single-user view: binds to loopback only and needs no token.
 *  /         interactive dashboard (one row per change)
 *  /report   the full report in the Yamazumi look (?days=90 or ?from=&to=)
 *  /explore  months, weeks, rules and changes, interactive; /events tells it when data arrives
 *  /report.pdf  the same, printed by a local Chromium browser */
export function serveLocalUi(rows: () => UiRow[], host: string, port: number, report?: ReportView, pdf?: (html: string) => Buffer, explore?: Explore) {
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("the local UI binds to loopback only; use `hub serve` for a team");
  const page = uiHtml();
  const listeners = new Set<ServerResponse>();
  let cached: { version: unknown; data: ExploreData } | null = null;
  const current = () => { const version = explore!.version(); if (cached?.version !== version) cached = { version, data: explore!.data() }; return cached!.data; };
  const server = createServer((req, res) => {
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    const url = new URL(req.url ?? "/", "http://local");
    if (url.pathname === "/" || url.pathname === "/app") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      let data: UiRow[] = [];
      try { data = rows(); } catch (e) { console.error(`[ui] ${(e as Error).message} Showing the demo.`); }
      const html = data.length ? withSource(page, data, new Date().toISOString().slice(0, 10)) : page;
      res.end(report ? html.replace(/<\/body>/i, NAV + "</body>") : html);
      return;
    }
    if (explore && url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" }).write("retry: 5000\n\n");
      listeners.add(res); res.on("close", () => listeners.delete(res));
      return;
    }
    if (explore && (url.pathname === "/explore" || url.pathname === "/explore.json")) {
      try {
        const data = current(), json = url.pathname === "/explore.json";
        res.writeHead(200, { "content-type": json ? "application/json" : "text/html; charset=utf-8", "cache-control": "no-store" }).end(json ? JSON.stringify(data) : explore.html(data));
      } catch (e) { res.writeHead(500, { "content-type": "text/plain" }).end((e as Error).message); }
      return;
    }
    if (report && (url.pathname === "/report" || url.pathname === "/report.pdf")) {
      const { from, to } = reportWindow(url.searchParams);
      try {
        const html = report(from, to);
        if (url.pathname === "/report.pdf") {
          if (!pdf) { res.writeHead(501).end("PDF needs Chrome, Chromium or Edge"); return; }
          res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `inline; filename="yamazumi-${from}-${to}.pdf"` }).end(pdf(html));
        } else res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html);
      } catch (e) { res.writeHead(500, { "content-type": "text/plain" }).end((e as Error).message); }
      return;
    }
    res.writeHead(404).end();
  });
  // A collection commits many times. Tell open pages once it has been quiet for two checks.
  if (explore) {
    let sent = explore.version(), last = sent;
    const timer = setInterval(() => {
      const v = explore.version();
      if (v === last && v !== sent) { sent = v; for (const l of listeners) l.write("event: ledger\ndata: {}\n\n"); }
      else if (v === sent) for (const l of listeners) l.write(": still here\n\n");
      last = v;
    }, 10_000);
    server.on("close", () => { clearInterval(timer); for (const l of listeners) l.end(); });
  }
  server.listen(port, host, () => console.error(`[ui] http://${host}:${port}/`));
  return server;
}
