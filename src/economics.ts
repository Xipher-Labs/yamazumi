import type { ChangeDetail } from "./breakdown.ts";

export type EvidenceKind = "measured" | "estimated" | "manual";
export type Link = {
  initiative?: string; feature?: string; task?: string; model?: string; agents?: number;
  correctionOf?: number; evidence?: "confirmed" | "inferred"; complexity?: string;
  marginalUsd?: number; interventions?: number; retries?: number;
};
export type Window = { stratum: string; agents: number; kept: number; hours: number; usd: number; from?: string; to?: string };
export type InvoiceLine = { label: string; usd: number };
export type Invoice = { usd: number; lines?: InvoiceLine[] };
export type Inputs = { actualAgentUsd?: number; invoice?: Invoice; changes?: Record<string, Link>; windows?: Window[] };

const TOP = new Set(["actualAgentUsd", "invoice", "changes", "windows"]);
const LINK = new Set(["initiative", "feature", "task", "model", "agents", "correctionOf", "evidence", "complexity", "marginalUsd", "interventions", "retries"]);
const WINDOW = new Set(["stratum", "agents", "kept", "hours", "usd", "from", "to"]);
const INVOICE = new Set(["usd", "lines"]);
const LINE = new Set(["label", "usd"]);
const STRINGS = ["initiative", "feature", "task", "model", "complexity"] as const;
const AMOUNTS = ["marginalUsd", "interventions", "retries"] as const;

function amount(n: number | undefined) {
  if (n === undefined) return null;
  if (!Number.isFinite(n) || n < 0) throw new Error("Expected non-negative cost or count");
  return n;
}

function rejectUnknown(obj: Record<string, unknown>, allowed: Set<string>, where: string) {
  const extra = Object.keys(obj).filter((k) => !allowed.has(k));
  if (extra.length) throw new Error(`Unknown ${where} field: ${extra.join(", ")}`);
}

function finite(n: unknown, name: string) {
  if (typeof n !== "number" || !Number.isFinite(n)) throw new Error(`${name} must be a finite number`);
  return n;
}

function nonNegative(n: unknown, name: string) {
  const v = finite(n, name);
  if (v < 0) throw new Error(`${name} must be a non-negative number`);
  return v;
}

export function parseEconomicsInput(raw: unknown): Inputs {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Economics input must be an object");
  const input = raw as Record<string, unknown>;
  rejectUnknown(input, TOP, "economics");
  if (input.actualAgentUsd !== undefined) nonNegative(input.actualAgentUsd, "actualAgentUsd");
  if (input.invoice !== undefined) {
    if (typeof input.invoice !== "object" || input.invoice == null || Array.isArray(input.invoice)) throw new Error("invoice must be an object");
    const invoice = input.invoice as Record<string, unknown>;
    rejectUnknown(invoice, INVOICE, "invoice");
    nonNegative(invoice.usd, "invoice.usd");
    if (invoice.lines !== undefined) {
      if (!Array.isArray(invoice.lines)) throw new Error("invoice.lines must be an array");
      for (const line of invoice.lines) {
        if (typeof line !== "object" || line == null || Array.isArray(line)) throw new Error("Invalid invoice line");
        rejectUnknown(line as Record<string, unknown>, LINE, "invoice line");
        if (typeof (line as InvoiceLine).label !== "string" || !(line as InvoiceLine).label) throw new Error("invoice line needs a label");
        nonNegative((line as InvoiceLine).usd, "invoice line usd");
      }
    }
  }
  if (input.changes !== undefined) {
    if (typeof input.changes !== "object" || input.changes == null || Array.isArray(input.changes)) throw new Error("changes must be an object keyed by PR number");
    for (const [id, link] of Object.entries(input.changes as Record<string, unknown>)) {
      if (!/^\d+$/.test(id) || typeof link !== "object" || link == null || Array.isArray(link)) throw new Error("Invalid change annotation for " + id);
      rejectUnknown(link as Record<string, unknown>, LINK, "change");
      const row = link as Record<string, unknown>;
      for (const key of STRINGS) if (row[key] != null && typeof row[key] !== "string") throw new Error(`${key} must be a string`);
      if (row.agents != null && (typeof row.agents !== "number" || !Number.isSafeInteger(row.agents) || row.agents < 1)) throw new Error("agents must be a positive integer");
      if (row.correctionOf != null && (typeof row.correctionOf !== "number" || !Number.isSafeInteger(row.correctionOf))) throw new Error("correctionOf must be a PR number");
      for (const key of AMOUNTS) if (row[key] != null) nonNegative(row[key], key);
      if (row.evidence != null && row.evidence !== "confirmed" && row.evidence !== "inferred") throw new Error("evidence must be confirmed or inferred");
      if (row.correctionOf != null && row.evidence == null) throw new Error("correctionOf requires evidence");
    }
  }
  if (input.windows !== undefined) {
    if (!Array.isArray(input.windows)) throw new Error("windows must be an array");
    for (const w of input.windows) {
      if (typeof w !== "object" || w == null || Array.isArray(w)) throw new Error("Invalid comparison window");
      rejectUnknown(w as Record<string, unknown>, WINDOW, "window");
    }
  }
  return input as Inputs;
}

function complexityOf(c: ChangeDetail, link: Link) {
  if (link.complexity) return link.complexity;
  if (!Number.isFinite(c.lines)) return "(unknown)";
  if (c.lines < 50) return "small";
  if (c.lines < 250) return "medium";
  return "large";
}

function hotfixOf(c: ChangeDetail) {
  if ((c.labels ?? []).some((l) => /hotfix/i.test(l))) return true;
  if (c.title && /\bhotfix\b/i.test(c.title)) return true;
  if (c.head_ref && /^hotfix(\/|$)/i.test(c.head_ref)) return true;
  return false;
}

function mapped(link: Link) {
  return Boolean(link.initiative || link.feature || link.task || link.model || link.agents || link.complexity);
}

function close(a: number, b: number) {
  return Math.abs(a - b) < 1e-9;
}

// Input spend belongs exclusively to the resolved cohort. Never add it to API equivalents.
export function economics(changes: ChangeDetail[], inputs: Inputs, unpriced: Set<number> = new Set()) {
  const actual = amount(inputs.actualAgentUsd);
  const known = new Set(changes.map((c) => String(c.number)));
  const outside = Object.keys(inputs.changes ?? {}).filter((id) => !known.has(id));
  const total = changes.reduce((a, c) => a + c.agent_usd, 0);
  const complete = !changes.some((c) => unpriced.has(c.number));
  const rows = changes.map((c) => {
    const link = inputs.changes?.[String(c.number)] ?? {};
    if (link.agents != null && (!Number.isSafeInteger(link.agents) || link.agents < 1)) throw new Error("Invalid concurrency");
    if (link.correctionOf != null && (!Number.isSafeInteger(link.correctionOf) || link.correctionOf <= 0 || link.correctionOf === c.number))
      throw new Error("Invalid correction reference");
    if (link.correctionOf != null && !known.has(String(link.correctionOf))) throw new Error("correctionOf must name a PR in this cohort");
    if (link.evidence != null && link.evidence !== "confirmed" && link.evidence !== "inferred") throw new Error("evidence must be confirmed or inferred");
    const api = unpriced.has(c.number) ? null : c.agent_usd;
    const allocated = actual != null && complete && total > 0 ? actual * c.agent_usd / total : null;
    const hotfix = hotfixOf(c);
    return {
      pr: c.number, status: c.status, feature: link.feature, initiative: link.initiative, task: link.task,
      model: link.model, agents: link.agents, api, allocated, ci: c.ci_usd, minutes: c.minutes, runs: c.ci_runs,
      lines: c.lines, complexity: complexityOf(c, link), hotfix,
      hotfixEvidence: hotfix ? "measured" as const : null,
      apiEvidence: api == null ? null : "estimated" as const,
      allocatedEvidence: allocated == null ? null : "manual" as const,
      ciEvidence: c.ci_usd == null ? null : "estimated" as const,
      mappingEvidence: mapped(link) ? "manual" as const : null,
      marginal: amount(link.marginalUsd), retries: amount(link.retries), interventions: amount(link.interventions),
      correctionOf: link.correctionOf, correction: link.correctionOf ? link.evidence! : "none",
      evidence: link.correctionOf ? link.evidence! : "none",
    };
  });
  type Row = typeof rows[number];
  function summary(group: Row[]) {
    const sum = (key: "api" | "allocated" | "ci" | "marginal" | "retries" | "interventions") =>
      !group.length || group.some((r) => r[key] == null) ? null : group.reduce((a, r) => a + r[key]!, 0);
    const kept = group.filter((r) => r.status === "kept").length, pending = group.filter((r) => r.status === "pending").length;
    const api = sum("api"), allocated = sum("allocated"), ci = sum("ci");
    const cost = allocated == null || ci == null ? null : allocated + ci;
    const confirmed = group.filter((r) => r.correction === "confirmed");
    return {
      changes: group.length, kept, pending, discarded: group.length - kept - pending, api, allocated, ci,
      allocatedWithCi: cost, marginal: sum("marginal"), interventions: sum("interventions"), retries: sum("retries"),
      ciRuns: group.reduce((a, r) => a + r.runs, 0), changeMinutes: group.reduce((a, r) => a + r.minutes, 0),
      apiPerKept: !kept || pending || api == null ? null : api / kept,
      costPerKept: !kept || pending || cost == null ? null : cost / kept,
      confirmedCorrections: confirmed.length, inferredCorrections: group.filter((r) => r.correction === "inferred").length,
      confirmedReworkApiShare: api ? confirmed.reduce((a, r) => a + (r.api ?? 0), 0) / api : null,
      hotfixes: group.filter((r) => r.hotfix).length,
    };
  }
  function by(key: (r: Row) => string) {
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const k = key(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
    return [...groups].map(([label, g]) => ({ label, ...summary(g) }));
  }
  const allocated = summary(rows).allocated;
  const invoice = reconcileInvoice(inputs.invoice, actual, allocated);
  return {
    actualAgentUsd: actual, outside, totals: summary(rows),
    invoiceReconciled: invoice.matched,
    invoice: invoice.detail,
    initiatives: by((r) => r.initiative ?? "(unmapped)"),
    features: by((r) => JSON.stringify([r.initiative, r.feature])),
    tasks: by((r) => JSON.stringify([r.initiative, r.feature, r.task])),
    models: by((r) => r.model ?? "(unmapped)"),
    concurrency: by((r) => String(r.agents ?? "(unmapped)")),
    complexity: by((r) => r.complexity),
    rows,
  };
}

function reconcileInvoice(invoice: Invoice | undefined, actual: number | null, allocated: number | null) {
  if (!invoice) {
    return {
      matched: actual == null || allocated == null ? null : close(allocated, actual),
      detail: null,
    };
  }
  const lineSum = invoice.lines ? invoice.lines.reduce((a, l) => a + l.usd, 0) : null;
  const deltaLinesVsInvoice = lineSum == null ? null : lineSum - invoice.usd;
  const deltaInvoiceVsCash = actual == null ? null : invoice.usd - actual;
  const linesOk = deltaLinesVsInvoice == null || close(deltaLinesVsInvoice, 0);
  const cashOk = deltaInvoiceVsCash == null || close(deltaInvoiceVsCash, 0);
  return {
    matched: linesOk && cashOk,
    detail: {
      usd: invoice.usd, lineSum, cashUsd: actual, allocatedUsd: allocated,
      deltaLinesVsInvoice, deltaInvoiceVsCash, causal: false as const,
    },
  };
}

// Compare matched time windows supplied by the operator, never infer causality from PR counts.
export function marginal(windows: Window[]) {
  const groups = new Map<string, Map<number, { hours: number; kept: number; usd: number }>>();
  const spans = new Map<string, { from: number; to: number }[]>();
  for (const w of windows) {
    if (!w.stratum || !Number.isSafeInteger(w.agents) || w.agents < 1 || !Number.isSafeInteger(w.kept) || w.kept < 0 ||
        !(w.hours > 0) || !Number.isFinite(w.hours) || amount(w.usd) == null) throw new Error("Invalid comparison window");
    if ((w.from == null) !== (w.to == null)) throw new Error("A comparison window needs both from and to, or neither");
    if (w.from && w.to) {
      const from = Date.parse(w.from), to = Date.parse(w.to);
      if (!(from < to)) throw new Error("Invalid comparison window");
      const prev = spans.get(w.stratum) ?? [];
      if (prev.some((s) => from < s.to && to > s.from)) throw new Error("Comparison windows in one stratum must not overlap");
      prev.push({ from, to });
      spans.set(w.stratum, prev);
    }
    if (!groups.has(w.stratum)) groups.set(w.stratum, new Map());
    const g = groups.get(w.stratum)!;
    const t = g.get(w.agents) ?? { hours: 0, kept: 0, usd: 0 };
    t.hours += w.hours; t.kept += w.kept; t.usd += w.usd; g.set(w.agents, t);
  }
  return [...groups].flatMap(([stratum, g]) => {
    const points = [...g].sort(([a], [b]) => a - b);
    return points.map(([agents, t], i) => {
      const prev = points[i - 1], rate = t.kept / t.hours;
      const delta = prev ? rate - prev[1].kept / prev[1].hours : null;
      return {
        stratum, agents, ...t, keptPerHour: rate, usdPerKept: t.kept ? t.usd / t.kept : null,
        extraKeptPerHourPerAgent: prev && delta != null ? delta / (agents - prev[0]) : null,
        incrementalUsdPerExtraKept: prev && delta != null && delta > 0 ? (t.usd / t.hours - prev[1].usd / prev[1].hours) / delta : null,
        causal: false,
      };
    });
  });
}
