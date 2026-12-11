import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import {
  ensureUsageTable,
  formatUsage,
  insertUsage,
  sumUsage,
  usageRow,
} from "../../../src-electron/engine/usage-store.js";

// The Release workflow installs with --ignore-scripts, so better-sqlite3 has no native build there; it
// sets LSC_NO_NATIVE_SQLITE. Anywhere else a missing native build fails this test.
describe.skipIf(process.env.LSC_NO_NATIVE_SQLITE === "1")("usage store", () => {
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

  it("keeps how each request ended, and gives an older table the column", () => {
    const db = new Database(":memory:");
    // The table as it was before requests that didn't finish were saved.
    db.exec(`CREATE TABLE llm_usage (
      conversation_id TEXT NOT NULL, run_id TEXT NOT NULL, round INTEGER NOT NULL, model TEXT,
      input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL, reported INTEGER NOT NULL, ms INTEGER NOT NULL,
      first_chunk_ms INTEGER, created_at TEXT NOT NULL)`);
    db.exec(`INSERT INTO llm_usage VALUES ('c1', 'r0', 0, 'm', 1, 1, 0, 0, 1, 10, NULL, '2026-01-01')`);
    ensureUsageTable(db);
    ensureUsageTable(db);

    const usage = { inputTokens: 40, outputTokens: 3, cacheReadTokens: 900, cacheWriteTokens: 0 };
    const stopped = usageRow("c1", "r1", { round: 0, usage, ms: 900, ended: "stopped" });
    const failed = usageRow("c1", "r1", { round: 1, ms: 300, ended: "failed" });
    const done = usageRow("c1", "r1", { round: 2, usage, ms: 1000 });
    for (const row of [stopped, failed, done]) insertUsage(db, row);
    const ended = db.prepare("SELECT run_id, round, ended FROM llm_usage ORDER BY run_id, round").all();
    expect(ended).toEqual([
      { run_id: "r0", round: 0, ended: "done" },
      { run_id: "r1", round: 0, ended: "stopped" },
      { run_id: "r1", round: 1, ended: "failed" },
      { run_id: "r1", round: 2, ended: "done" },
    ]);

    const totals = sumUsage([stopped, failed, done]);
    expect(totals).toMatchObject({ requests: 3, reported: 2, unfinished: 2, inputTokens: 80 });
    expect(formatUsage(totals)).toBe(
      "3 requests: in 80 + cache read 1,800 + cache write 0, out 6, 2.2 s, 2 cut short (counts so far)"
    );
    // Anything else read back as how it ended counts as done.
    expect(usageRow("c", "r", { round: 0, ms: 1, ended: "odd" as never }).ended).toBe("done");
  });
});
