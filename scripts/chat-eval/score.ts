/** Scoring and reporting for the chat eval (run.ts). Pure, so it is unit-tested. */
import type { RoundUsage } from "../../src-electron/engine/conversation.js";
import type { Usage } from "../../src-electron/llm/provider.js";

export interface EvalCase {
  id: string;
  kind: string;
  messages: string[];
  expect?: {
    tools_all?: string[];
    tools_any?: string[];
    tools_none?: string[];
    text_all?: string[];
    text_any?: string[];
    text_none?: string[];
  };
}

export interface Observed {
  tools: string[];
  text: string;
  errors: string[];
  writes: string[];
  rounds: RoundUsage[];
  /** The cause picker's requests, outside the chat rounds. */
  pickerUsage: Usage[];
  ms: number;
  firstChunkMs?: number;
}

export interface CaseResult {
  id: string;
  kind: string;
  passed: boolean;
  failures: string[];
  tools: string[];
  writes: string[];
  text: string;
  errors: string[];
  requests: number;
  /** Requests whose endpoint reported usage. */
  reported: number;
  usage: Usage;
  /** Cost in input-token equivalents (`costUnits`). */
  cost: number;
  ms: number;
  firstChunkMs?: number;
}

const ZERO: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export function addUsage(a: Usage, b: Usage | undefined): Usage {
  if (!b) return a;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

/**
 * Cost in input-token equivalents, at Claude's price ratios: a cache read costs 0.1 of an input
 * token, a cache write (5-minute) 1.25, an output token 5. Comparable between runs of one model;
 * multiply by the model's input price for money.
 */
export function costUnits(u: Usage): number {
  return u.inputTokens + 0.1 * u.cacheReadTokens + 1.25 * u.cacheWriteTokens + 5 * u.outputTokens;
}

/** Share of prompt tokens read from cache. */
export function cacheHitRate(u: Usage): number {
  const prompt = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  return prompt ? u.cacheReadTokens / prompt : 0;
}

/** What in a reply breaks the case's expectations (empty when it passes). */
export function checkExpect(c: EvalCase, o: Pick<Observed, "tools" | "text" | "errors">): string[] {
  const e = c.expect ?? {};
  const failures: string[] = [];
  const called = new Set(o.tools);
  const missing = (e.tools_all ?? []).filter((t) => !called.has(t));
  if (missing.length) failures.push(`didn't call ${missing.join(", ")}`);
  if (e.tools_any?.length && !e.tools_any.some((t) => called.has(t)))
    failures.push(`called none of ${e.tools_any.join(", ")}`);
  const forbidden = (e.tools_none ?? []).filter((t) => called.has(t));
  if (forbidden.length) failures.push(`called ${forbidden.join(", ")}`);
  const matches = (p: string) => new RegExp(p, "i").test(o.text);
  for (const p of e.text_all ?? []) if (!matches(p)) failures.push(`reply lacks /${p}/`);
  if (e.text_any?.length && !e.text_any.some(matches))
    failures.push(`reply matches none of ${e.text_any.map((p) => `/${p}/`).join(" ")}`);
  for (const p of e.text_none ?? []) if (matches(p)) failures.push(`reply has /${p}/`);
  if (o.errors.length) failures.push(`error: ${o.errors[0].slice(0, 200)}`);
  if (!o.text.trim() && !o.errors.length) failures.push("no reply");
  return failures;
}

/** Checks saved results again against edited cases, without calling the model. */
export function rescore(file: RunFile, cases: EvalCase[]): RunFile {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const results = file.results.map((r) => {
    const c = byId.get(r.id);
    if (!c) return r;
    const failures = checkExpect(c, r);
    return { ...r, failures, passed: failures.length === 0 };
  });
  return { ...file, results, totals: summarize(results) };
}

export function scoreCase(c: EvalCase, o: Observed): CaseResult {
  const failures = checkExpect(c, o);
  let usage = ZERO;
  let reported = 0;
  for (const r of o.rounds) {
    usage = addUsage(usage, r.usage);
    if (r.usage) reported++;
  }
  for (const u of o.pickerUsage) {
    usage = addUsage(usage, u);
    reported++;
  }
  return {
    id: c.id,
    kind: c.kind,
    passed: failures.length === 0,
    failures,
    tools: o.tools,
    writes: o.writes,
    text: o.text,
    errors: o.errors,
    requests: o.rounds.length + o.pickerUsage.length,
    reported,
    usage,
    cost: Math.round(costUnits(usage)),
    ms: o.ms,
    firstChunkMs: o.firstChunkMs,
  };
}

export interface Totals {
  cases: number;
  passed: number;
  requests: number;
  reported: number;
  usage: Usage;
  cost: number;
  cacheHitRate: number;
  medianMs: number;
  medianFirstChunkMs: number | null;
  line: string;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const k = (n: number) =>
  Math.abs(n) >= 10_000 ? `${Math.round(n / 1000)}k` : String(Math.round(n));

export function summarize(results: CaseResult[]): Totals {
  const usage = results.reduce((u, r) => addUsage(u, r.usage), ZERO);
  const firsts = results.map((r) => r.firstChunkMs).filter((v): v is number => v !== undefined);
  const t = {
    cases: results.length,
    passed: results.filter((r) => r.passed).length,
    requests: results.reduce((n, r) => n + r.requests, 0),
    reported: results.reduce((n, r) => n + r.reported, 0),
    usage,
    cost: results.reduce((n, r) => n + r.cost, 0),
    cacheHitRate: cacheHitRate(usage),
    medianMs: median(results.map((r) => r.ms)),
    medianFirstChunkMs: firsts.length ? median(firsts) : null,
  };
  const noUsage = t.reported < t.requests ? ` (${t.requests - t.reported} reported no usage)` : "";
  const line =
    `Passed ${t.passed}/${t.cases}. ${t.requests} requests${noUsage}: ` +
    `in ${k(usage.inputTokens)}, cache read ${k(usage.cacheReadTokens)}, cache write ${k(usage.cacheWriteTokens)}, out ${k(usage.outputTokens)}; ` +
    `cost ${k(t.cost)} input-token equivalents; ${Math.round(t.cacheHitRate * 100)}% of prompt tokens from cache; ` +
    `median ${(t.medianMs / 1000).toFixed(1)} s per case` +
    (t.medianFirstChunkMs !== null
      ? `, first text after ${(t.medianFirstChunkMs / 1000).toFixed(1)} s`
      : "");
  return { ...t, line };
}

export interface RunFile {
  startedAt: string;
  org: string;
  model: string;
  cache: boolean;
  results: CaseResult[];
  totals: Totals;
}

const pct = (a: number, b: number) =>
  a ? `${b >= a ? "+" : ""}${Math.round(((b - a) / a) * 100)}%` : "n/a";

/** A before/after report: totals, then each case whose pass/fail changed, then the biggest cost moves. */
export function compareRuns(a: RunFile, b: RunFile): string {
  const lines: string[] = [];
  lines.push(`Before: ${a.startedAt} ${a.model}, caching ${a.cache ? "on" : "off"}`);
  lines.push(`After:  ${b.startedAt} ${b.model}, caching ${b.cache ? "on" : "off"}`);
  lines.push("");
  lines.push(`Passed  ${a.totals.passed}/${a.totals.cases} → ${b.totals.passed}/${b.totals.cases}`);
  lines.push(
    `Cost    ${k(a.totals.cost)} → ${k(b.totals.cost)} (${pct(a.totals.cost, b.totals.cost)})`
  );
  lines.push(
    `Input   ${k(a.totals.usage.inputTokens)} → ${k(b.totals.usage.inputTokens)} fresh, ${k(a.totals.usage.cacheReadTokens)} → ${k(b.totals.usage.cacheReadTokens)} from cache`
  );
  lines.push(`Output  ${k(a.totals.usage.outputTokens)} → ${k(b.totals.usage.outputTokens)}`);
  lines.push(
    `Median  ${(a.totals.medianMs / 1000).toFixed(1)} s → ${(b.totals.medianMs / 1000).toFixed(1)} s per case`
  );

  // A case may run several times (--repeat): compare pass rates and mean cost per id.
  const byId = (f: RunFile) => {
    const m = new Map<string, { runs: number; passed: number; cost: number }>();
    for (const r of f.results) {
      const e = m.get(r.id) ?? { runs: 0, passed: 0, cost: 0 };
      e.runs++;
      if (r.passed) e.passed++;
      e.cost += r.cost;
      m.set(r.id, e);
    }
    return m;
  };
  const before = byId(a);
  const after = byId(b);
  const changed: string[] = [];
  const moves: Array<[string, number, number]> = [];
  for (const [id, x] of after) {
    const y = before.get(id);
    if (!y) continue;
    const ra = y.passed / y.runs;
    const rb = x.passed / x.runs;
    if (ra !== rb) {
      const why = b.results.find((r) => r.id === id && !r.passed)?.failures.join("; ");
      changed.push(
        `  ${id}: ${y.passed}/${y.runs} → ${x.passed}/${x.runs}${rb < ra && why ? ` (${why})` : ""}`
      );
    }
    moves.push([id, y.cost / y.runs, x.cost / x.runs]);
  }
  if (changed.length) lines.push("", "Pass rate changed:", ...changed);
  moves.sort((p, q) => Math.abs(q[2] - q[1]) - Math.abs(p[2] - p[1]));
  if (moves.length) {
    lines.push("", "Biggest cost changes:");
    for (const [id, x, y] of moves.slice(0, 8))
      lines.push(`  ${id}: ${k(x)} → ${k(y)} (${pct(x, y)})`);
  }
  return lines.join("\n");
}
