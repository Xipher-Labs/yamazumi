import { backup, type DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function revisionToken(revision: string) {
  const value = revision.trim();
  if (!value) throw new Error("Supply the source revision");
  if (/[\\/]/.test(value) || value.includes("..")) throw new Error("Revision must be a source identifier, not a filesystem path");
  return value;
}

// Each export is a new local checkpoint. Refuse to overwrite any previous directory.
// The backup stays on disk: this command never uploads the ledger or records private paths.
export async function checkpoint(db: DatabaseSync, dir: string, repo: string, prices: string, fleet: unknown, revision: string) {
  const rev = revisionToken(revision);
  if (!existsSync(prices)) throw new Error("Price book not found");
  mkdirSync(dir, { mode: 0o700 });
  const ledger = join(dir, "ledger.db");
  const started = new Date().toISOString();
  await backup(db, ledger);
  const captured = new Date().toISOString();
  const write = (name: string, data: string | Buffer) => writeFileSync(join(dir, name), data, { flag: "wx", mode: 0o400 });
  write("prices.json", readFileSync(prices));
  write("fleet.json", JSON.stringify(fleet));
  const hashes: Record<string, string> = {};
  for (const file of ["ledger.db", "prices.json", "fleet.json"]) {
    chmodSync(join(dir, file), 0o400);
    hashes[file] = await digest(join(dir, file));
  }
  write("manifest.json", JSON.stringify({ format: 1, repo, revision: rev, started, captured, node: process.version, hashes }, null, 2));
}
