import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import {
  createSetupRunStore,
  ensureSetupTables,
  INTERRUPTED_RUN,
  INTERRUPTED_WRITE,
  SetupRunBusyError,
  type NewSetupRun,
} from "../../../src-electron/engine/setup-run-store.js";

const run = (over: Partial<NewSetupRun> = {}): NewSetupRun => ({
  org: "Admin@Example.com",
  skillDir: "/skills/om-configure",
  skillCommit: "abc1234",
  skillDirty: false,
  runDir: "/work/runs/run-01",
  ...over,
});

const write = { act: "7", step: "7.18", method: "PATCH" as const, path: "/services/data/v67.0/sobjects/RecordType/012x", target: "Quote record type", body: '{"IsActive":true}', before: '{"IsActive":false}' };

const at = (iso: string) => new Date(iso);

// The Release workflow installs with --ignore-scripts, so better-sqlite3 has no native build there; it
// sets LSC_NO_NATIVE_SQLITE. Anywhere else a missing native build fails this test.
describe.skipIf(process.env.LSC_NO_NATIVE_SQLITE === "1")("setup run store", () => {
  const fresh = () => createSetupRunStore(new Database(":memory:"));

  it("creates a running run and reads it back, with the org lowercased", () => {
    const store = fresh();
    const r = store.create(run({ act: "0", skillDirty: true }), at("2026-12-09T10:00:00Z"));
    expect(r).toMatchObject({ org: "admin@example.com", skillDir: "/skills/om-configure", skillCommit: "abc1234", skillDirty: true, runDir: "/work/runs/run-01", status: "running", act: "0", error: null, createdAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-09T10:00:00.000Z" });
    expect(store.get(r.id)).toEqual(r);
    expect(store.get("nope")).toBeNull();
    expect(store.live("ADMIN@example.com")?.id).toBe(r.id);
  });

  it("can run its table setup again on the same database", () => {
    const db = new Database(":memory:");
    ensureSetupTables(db);
    const store = createSetupRunStore(db);
    ensureSetupTables(db);
    expect(store.create(run()).status).toBe("running");
  });

  it("refuses a second live run in the same org, not in another", () => {
    const store = fresh();
    const first = store.create(run());
    let err: unknown;
    try {
      store.create(run({ org: "admin@EXAMPLE.com", runDir: "/work/runs/run-02" }));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SetupRunBusyError);
    expect(err).toMatchObject({ org: "admin@example.com", runId: first.id });
    expect(store.list("admin@example.com")).toHaveLength(1);
    expect(store.create(run({ org: "other@example.com" })).status).toBe("running");
  });

  it("counts a waiting run as live", () => {
    const store = fresh();
    const first = store.create(run());
    store.update(first.id, { status: "waiting" });
    expect(store.live("admin@example.com")?.status).toBe("waiting");
    expect(() => store.create(run())).toThrow(SetupRunBusyError);
  });

  it("starts a new run once the live one has ended", () => {
    const store = fresh();
    const first = store.create(run());
    store.update(first.id, { status: "done" });
    expect(store.live("admin@example.com")).toBeNull();
    expect(store.create(run({ runDir: "/work/runs/run-02" })).status).toBe("running");
  });

  it("refuses to resume a stopped run while another run in the org is live", () => {
    const store = fresh();
    const old = store.create(run());
    store.update(old.id, { status: "stopped" });
    const current = store.create(run({ runDir: "/work/runs/run-02" }));
    expect(() => store.update(old.id, { status: "running" })).toThrow(SetupRunBusyError);
    expect(store.get(old.id)?.status).toBe("stopped");
    store.update(current.id, { status: "failed", error: "no answer" });
    expect(store.update(old.id, { status: "running" }).status).toBe("running");
  });

  it("updates only what the patch names", () => {
    const store = fresh();
    const r = store.create(run({ act: "0" }), at("2026-12-09T10:00:00Z"));
    const next = store.update(r.id, { act: "1", skillCommit: "def5678", skillDirty: true }, at("2026-12-09T11:00:00Z"));
    expect(next).toMatchObject({ act: "1", skillCommit: "def5678", skillDirty: true, status: "running", runDir: "/work/runs/run-01", createdAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-09T11:00:00.000Z" });
    expect(store.update(r.id, { error: null }).act).toBe("1");
    expect(() => store.update("nope", { act: "2" })).toThrow(/No guided setup run/);
  });

  it("lists an org's runs newest first", () => {
    const store = fresh();
    const a = store.create(run({ runDir: "/a" }), at("2026-12-09T10:00:00Z"));
    store.update(a.id, { status: "done" });
    const b = store.create(run({ runDir: "/b" }), at("2026-12-09T12:00:00Z"));
    store.update(b.id, { status: "stopped" });
    const c = store.create(run({ runDir: "/c" }), at("2026-12-09T11:00:00Z"));
    store.create(run({ org: "other@example.com" }));
    expect(store.list("Admin@Example.com").map((r) => r.runDir)).toEqual(["/b", "/c", "/a"]);
    expect(store.list("Admin@Example.com").map((r) => r.id)).toEqual([b.id, c.id, a.id]);
    expect(store.list("nobody@example.com")).toEqual([]);
  });

  it("saves a write as pending before it is sent, then confirms it", () => {
    const store = fresh();
    const r = store.create(run());
    const w = store.beginWrite(r.id, write, at("2026-12-09T10:05:00Z"));
    expect(w).toMatchObject({ runId: r.id, act: "7", step: "7.18", method: "PATCH", target: "Quote record type", body: '{"IsActive":true}', before: '{"IsActive":false}', state: "pending", readback: null, error: null, createdAt: "2026-12-09T10:05:00.000Z", settledAt: null });
    expect(store.unsettled(r.id).map((x) => x.id)).toEqual([w.id]);
    const done = store.settleWrite(w.id, "confirmed", { readback: '{"IsActive":true}' }, at("2026-12-09T10:05:02Z"));
    expect(done).toMatchObject({ state: "confirmed", readback: '{"IsActive":true}', settledAt: "2026-12-09T10:05:02.000Z" });
    expect(store.unsettled(r.id)).toEqual([]);
  });

  it("keeps a run's writes in the order they were made", () => {
    const store = fresh();
    const r = store.create(run());
    const other = store.create(run({ org: "other@example.com" }));
    const t = at("2026-12-09T10:00:00Z"); // same timestamp: order comes from the sequence, not the clock
    const one = store.beginWrite(r.id, { ...write, step: "7.1" }, t);
    store.beginWrite(other.id, { ...write, step: "9.9" }, t);
    const two = store.beginWrite(r.id, { ...write, step: "7.2", method: "POST", body: undefined, before: undefined }, t);
    const three = store.beginWrite(r.id, { ...write, step: "7.3", method: "PUT" }, t);
    expect(store.writes(r.id).map((x) => x.id)).toEqual([one.id, two.id, three.id]);
    expect(two).toMatchObject({ body: null, before: null, method: "POST" });
    expect(store.writes(other.id).map((x) => x.step)).toEqual(["9.9"]);
  });

  it("refuses a write for a missing run, a run that isn't running, or a method that doesn't write", () => {
    const store = fresh();
    const r = store.create(run());
    expect(() => store.beginWrite("nope", write)).toThrow(/No guided setup run/);
    expect(() => store.beginWrite(r.id, { ...write, method: "GET" as never })).toThrow(/Not a write method/);
    expect(() => store.beginWrite(r.id, { ...write, method: "DELETE" as never })).toThrow(/Not a write method/);
    store.update(r.id, { status: "waiting" });
    expect(() => store.beginWrite(r.id, write)).toThrow(/is waiting/);
    store.update(r.id, { status: "stopped" });
    expect(() => store.beginWrite(r.id, write)).toThrow(/is stopped/);
    expect(store.writes(r.id)).toEqual([]);
  });

  it("never settles a write twice", () => {
    const store = fresh();
    const r = store.create(run());
    const ok = store.beginWrite(r.id, write);
    store.settleWrite(ok.id, "confirmed");
    expect(() => store.settleWrite(ok.id, "failed", { error: "late" })).toThrow(/already confirmed/);
    const bad = store.beginWrite(r.id, write);
    store.settleWrite(bad.id, "failed", { error: "FIELD_INTEGRITY_EXCEPTION" });
    expect(() => store.settleWrite(bad.id, "confirmed")).toThrow(/already failed/);
    expect(store.writes(r.id).map((x) => x.state)).toEqual(["confirmed", "failed"]);
    expect(() => store.settleWrite(ok.id, "pending" as never)).toThrow();
    expect(() => store.settleWrite("nope", "confirmed")).toThrow(/No guided setup change/);
  });

  it("settles an unknown write once the org has been read", () => {
    const store = fresh();
    const r = store.create(run());
    const lost = store.beginWrite(r.id, write);
    const unclear = store.settleWrite(lost.id, "unknown", { error: "connection reset" });
    expect(unclear).toMatchObject({ state: "unknown", error: "connection reset", settledAt: null });
    expect(store.unsettled(r.id).map((x) => x.id)).toEqual([lost.id]);
    const found = store.settleWrite(lost.id, "not_applied", { readback: '{"IsActive":false}' }, at("2026-12-09T10:10:00Z"));
    expect(found).toMatchObject({ state: "not_applied", readback: '{"IsActive":false}', error: "connection reset", settledAt: "2026-12-09T10:10:00.000Z" });
    expect(store.unsettled(r.id)).toEqual([]);
  });

  it("after a restart, stops live runs and marks pending writes unknown in one go", () => {
    const store = fresh();
    const running = store.create(run(), at("2026-12-09T09:00:00Z"));
    const waiting = store.create(run({ org: "two@example.com" }));
    store.update(waiting.id, { status: "waiting" });
    const done = store.create(run({ org: "three@example.com" }));
    store.update(done.id, { status: "done" });
    const pending = store.beginWrite(running.id, write);
    const confirmed = store.beginWrite(running.id, write);
    store.settleWrite(confirmed.id, "confirmed");
    const unclear = store.beginWrite(running.id, write);
    store.settleWrite(unclear.id, "unknown", { error: "connection reset" });

    expect(store.recoverInterrupted(at("2026-12-09T12:00:00Z"))).toEqual({ runs: 2, writes: 1 });
    expect(store.get(running.id)).toMatchObject({ status: "stopped", error: INTERRUPTED_RUN, updatedAt: "2026-12-09T12:00:00.000Z" });
    expect(store.get(waiting.id)).toMatchObject({ status: "stopped", error: INTERRUPTED_RUN });
    expect(store.get(done.id)).toMatchObject({ status: "done", error: null });
    const byId = new Map(store.writes(running.id).map((x) => [x.id, x]));
    expect(byId.get(pending.id)).toMatchObject({ state: "unknown", error: INTERRUPTED_WRITE, settledAt: null });
    expect(byId.get(confirmed.id)?.state).toBe("confirmed");
    expect(byId.get(unclear.id)).toMatchObject({ state: "unknown", error: "connection reset" });
    expect(store.unsettled(running.id).map((x) => x.id)).toEqual([pending.id, unclear.id]);
    expect(store.live("admin@example.com")).toBeNull();
    expect(store.recoverInterrupted()).toEqual({ runs: 0, writes: 0 });
    // The org is free again: a resumed run can go live.
    expect(store.update(running.id, { status: "running", error: null }).status).toBe("running");
  });

  it("keeps runs and writes when the store is opened again on the same file", async () => {
    const { mkdtempSync, rmSync } = await import("fs");
    const { join } = await import("path");
    const { tmpdir } = await import("os");
    const dir = mkdtempSync(join(tmpdir(), "setup-runs-"));
    try {
      const file = join(dir, "history.db");
      const db1 = new Database(file);
      const r = createSetupRunStore(db1).create(run());
      createSetupRunStore(db1).beginWrite(r.id, write);
      db1.close();
      const db2 = new Database(file);
      const again = createSetupRunStore(db2);
      expect(again.recoverInterrupted()).toEqual({ runs: 1, writes: 1 });
      expect(again.unsettled(r.id)).toHaveLength(1);
      db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
