import { createReadStream, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export async function* readLines(path: string): AsyncGenerator<string> {
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

export function walkJsonl(root: string): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
    }
  }
  return out;
}

export function statOrNull(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

export function n(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Matches PR references for one repo inside free text (tool calls, outputs). */
export function prMentionRegexes(repo: string): RegExp[] {
  const esc = repo.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return [
    new RegExp(`github\\.com/${esc}/pull/(\\d{1,6})`, "g"),
    /\bgh pr (?:create|view|checks|merge|diff|comment|review|ready|edit|checkout)\s+(\d{1,6})\b/g,
    /--pr[ =](\d{1,6})\b/g,
  ];
}
