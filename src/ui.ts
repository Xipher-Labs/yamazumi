// Serves the self-contained web reports (web/Yamazumi.html) with real change rows injected
// through the page's `window.yzSource` hook. Without rows the page runs its synthetic demo.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { ChangeRow } from "./export-changes.ts";

const WEB = new URL("../web/", import.meta.url).pathname;

export function uiHtml(): string {
  const built = WEB + "Yamazumi.html";
  if (!existsSync(built)) execFileSync(process.execPath, ["build.cjs"], { cwd: WEB, stdio: "inherit" });
  return readFileSync(built, "utf8");
}

/** Inject rows before any page script runs. `<` is escaped so the JSON cannot close the tag. */
export function withSource(html: string, rows: ChangeRow[], asOf: string): string {
  const json = JSON.stringify({ rows, asOf, demo: false }).replace(/</g, "\\u003c");
  return html.replace(/<head([^>]*)>/i, (m) => `${m}<script>window.yzSource=${json}</script>`);
}

/** Local, single-user view: binds to loopback only and needs no token. */
export function serveLocalUi(rows: () => ChangeRow[], host: string, port: number) {
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("the local UI binds to loopback only; use `hub serve` for a team");
  const page = uiHtml();
  const server = createServer((req, res) => {
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    if (req.url === "/" || req.url === "/app") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      let data: ChangeRow[] = [];
      try { data = rows(); } catch (e) { console.error(`[ui] ${(e as Error).message} Showing the demo.`); }
      res.end(data.length ? withSource(page, data, new Date().toISOString().slice(0, 10)) : page);
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(port, host, () => console.error(`[ui] http://${host}:${port}/`));
  return server;
}
