// Builds the npm package without dependencies: Node's own type stripper turns src/*.ts into
// dist/*.js (Node does not strip types inside node_modules, so the published package must be
// JavaScript), rewrites relative ".ts" imports to ".js", and builds the web reports.
import { stripTypeScriptTypes } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const src = join(root, "src"), out = join(root, "dist");
rmSync(out, { recursive: true, force: true });

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
for (const file of walk(src).filter((f) => f.endsWith(".ts"))) {
  let js = stripTypeScriptTypes(readFileSync(file, "utf8"), { mode: "strip" });
  js = js.replace(/(from\s+["']|import\(\s*["'])(\.{1,2}\/[^"']+)\.ts(["'])/g, "$1$2.js$3");
  const dest = join(out, relative(src, file)).replace(/\.ts$/, ".js");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, js);
}
chmodSync(join(out, "cli.js"), 0o755);
execFileSync(process.execPath, ["build.cjs"], { cwd: join(root, "web"), stdio: "inherit" });
console.error(`[build] ${walk(out).length} files in dist/, web reports built`);
