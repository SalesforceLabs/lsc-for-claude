import type Database from "better-sqlite3";
import type { Usage } from "../llm/provider.js";
import type { RequestEnd, RoundUsage } from "./conversation.js";

/**
 * Tokens and time per model request of a chat run, kept beside the history so cost and speed can be
 * compared before and after a change (`docs/design/perf-cost-plan.md`). Nothing here reaches the model.
 * The table lives in the history database (`history.ts` creates it and saves rows with `recordUsage`).
 */

export interface UsageRow extends Usage {
  conversationId: string;
  /** Groups the requests of one user message. */
  runId: string;
  round: number;
  model: string | null;
  ms: number;
  firstChunkMs: number | null;
  /** False when the endpoint reported no usage; the token counts are then 0. */
  reported: boolean;
  /**
   * How the request ended. When it was stopped or failed before the reply finished, the counts are
   * what the stream had reported by then (often the input and cache counts and part of the output),
   * so they may be lower than what the endpoint counted.
   */
  ended: RequestEnd;
  createdAt: string;
}

export interface UsageTotals extends Usage {
  requests: number;
  /** Requests whose endpoint reported usage. */
  reported: number;
  /** Requests stopped or failed before the reply finished; their counts may be short. */
  unfinished: number;
  ms: number;
}

const REQUEST_ENDS: readonly RequestEnd[] = ["done", "stopped", "failed"];

export function ensureUsageTable(d: Database.Database): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS llm_usage (
      conversation_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      round INTEGER NOT NULL,
      model TEXT,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL,
      reported INTEGER NOT NULL,
      ms INTEGER NOT NULL,
      first_chunk_ms INTEGER,
      created_at TEXT NOT NULL,
      ended TEXT NOT NULL DEFAULT 'done'
    );
    CREATE INDEX IF NOT EXISTS idx_llm_usage_conv ON llm_usage(conversation_id);
  `);
  // Tables made before `ended` only hold requests that finished, which is what the default says.
  const columns = d.prepare("PRAGMA table_info(llm_usage)").all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === "ended")) {
    d.exec("ALTER TABLE llm_usage ADD COLUMN ended TEXT NOT NULL DEFAULT 'done'");
  }
}

/** The row saved for one request of a run. */
export function usageRow(
  conversationId: string,
  runId: string,
  round: RoundUsage,
  now = new Date()
): UsageRow {
  const u = round.usage;
  return {
    conversationId,
    runId,
    round: round.round,
    model: round.model ?? null,
    inputTokens: u?.inputTokens ?? 0,
    outputTokens: u?.outputTokens ?? 0,
    cacheReadTokens: u?.cacheReadTokens ?? 0,
    cacheWriteTokens: u?.cacheWriteTokens ?? 0,
    reported: !!u,
    ended: round.ended && REQUEST_ENDS.includes(round.ended) ? round.ended : "done",
    ms: Math.round(round.ms),
    firstChunkMs: round.firstChunkMs === undefined ? null : Math.round(round.firstChunkMs),
    createdAt: now.toISOString(),
  };
}

export function insertUsage(d: Database.Database, row: UsageRow): void {
  d.prepare(
    `INSERT INTO llm_usage (conversation_id, run_id, round, model, input_tokens, output_tokens, cache_read_tokens,
       cache_write_tokens, reported, ms, first_chunk_ms, created_at, ended) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.conversationId,
    row.runId,
    row.round,
    row.model,
    row.inputTokens,
    row.outputTokens,
    row.cacheReadTokens,
    row.cacheWriteTokens,
    row.reported ? 1 : 0,
    row.ms,
    row.firstChunkMs,
    row.createdAt,
    row.ended
  );
}

export function sumUsage(
  rows: Array<Pick<UsageRow, keyof Usage | "ms" | "reported"> & { ended?: RequestEnd }>
): UsageTotals {
  const totals: UsageTotals = {
    requests: 0,
    reported: 0,
    unfinished: 0,
    ms: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  for (const r of rows) {
    totals.requests++;
    if (r.reported) totals.reported++;
    if (r.ended && r.ended !== "done") totals.unfinished++;
    totals.ms += r.ms;
    totals.inputTokens += r.inputTokens;
    totals.outputTokens += r.outputTokens;
    totals.cacheReadTokens += r.cacheReadTokens;
    totals.cacheWriteTokens += r.cacheWriteTokens;
  }
  return totals;
}

/**
 * One line for the log: requests, tokens in (fresh / cache read / cache written), out, and time, plus
 * how many requests were cut short.
 */
export function formatUsage(t: UsageTotals): string {
  const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString("en-US"));
  const tokens = t.reported
    ? `in ${k(t.inputTokens)} + cache read ${k(t.cacheReadTokens)} + cache write ${k(t.cacheWriteTokens)}, out ${k(t.outputTokens)}`
    : "no usage reported";
  const unfinished = t.unfinished ? `, ${t.unfinished} cut short (counts so far)` : "";
  return `${t.requests} request${t.requests === 1 ? "" : "s"}: ${tokens}, ${(t.ms / 1000).toFixed(1)} s${unfinished}`;
}
