// Issue keys used to link a pull request, an Orca dispatch and a Primary issue line.
// `#N` is always recognised. Project keys come from config `issue_pattern`
// (default `[A-Z][A-Z0-9]+-\d+`, which matches ENG-42, LIC-9 and similar).

export const DEFAULT_ISSUE_PATTERN = "[A-Z][A-Z0-9]+-\\d+";

export function resolvedIssuePattern(pattern?: string): string {
  const p = pattern?.trim() || DEFAULT_ISSUE_PATTERN;
  try { new RegExp(p); return p; } catch { return DEFAULT_ISSUE_PATTERN; }
}

/** Primary issue declared in a pull request body: `#42` or a project key such as `ENG-42`. */
export function primaryIssueFromBody(body: string, pattern?: string): string | null {
  const p = resolvedIssuePattern(pattern);
  return body.match(new RegExp(`Primary issue:\\s*(#\\d+|${p})`, "i"))?.[1] ?? null;
}

/** Hash numbers are stored as digits; project keys are stored as written. */
export function issueRefRes(pattern?: string): RegExp[] {
  const p = resolvedIssuePattern(pattern);
  return [/#(\d{3,6})\b/g, new RegExp(`\\b(${p})\\b`, "g")];
}
