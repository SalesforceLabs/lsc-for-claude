import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import {
  ensureUsageTable,
  formatUsage,
  insertUsage,
  sumUsage,
  usageRow,
} from "../../../src-electron/engine/usage-store.js";

// The Release workflow installs with --ignore-scripts, so better-sqlite3 has no native build there.
const sqlite = (() => {
  try {
    new Database(":memory:").close();
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!sqlite)("usage store", () => {
  it("saves a row per request and sums a run", () => {
    const db = new Database(":memory:");
    ensureUsageTable(db);
    ensureUsageTable(db); // safe to run again
    const usage = {
      inputTokens: 200,
      outputTokens: 40,
      cacheReadTokens: 27_000,
      cacheWriteTokens: 0,
    };
    insertUsage(
      db,
      usageRow("c1", "r1", { round: 0, model: "m", usage, ms: 1200.4, firstChunkMs: 800 })
    );
    insertUsage(db, usageRow("c1", "r1", { round: 1, ms: 500 }));
    const rows = db.prepare("SELECT * FROM llm_usage ORDER BY round").all() as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      round: 0,
      model: "m",
      cache_read_tokens: 27_000,
      reported: 1,
      ms: 1200,
      first_chunk_ms: 800,
    });
    expect(rows[1]).toMatchObject({
      round: 1,
      model: null,
      input_tokens: 0,
      reported: 0,
      first_chunk_ms: null,
    });

    const totals = sumUsage([
      usageRow("c1", "r1", { round: 0, usage, ms: 1200 }),
      usageRow("c1", "r1", { round: 1, ms: 500 }),
    ]);
    expect(totals).toMatchObject({
      requests: 2,
      reported: 1,
      inputTokens: 200,
      cacheReadTokens: 27_000,
      ms: 1700,
    });
    expect(formatUsage(totals)).toBe(
      "2 requests: in 200 + cache read 27k + cache write 0, out 40, 1.7 s"
    );
    expect(formatUsage(sumUsage([usageRow("c", "r", { round: 0, ms: 100 })]))).toBe(
      "1 request: no usage reported, 0.1 s"
    );
  });
});
