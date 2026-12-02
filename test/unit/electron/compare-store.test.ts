import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { loadCompare, saveCompare } from "../../../src-electron/compare-store.js";
import { comparedAgo } from "../../../src-renderer/components/studio/compare-logic.js";

describe("compare store", () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "roz-compare-"));
  const done = { jobId: "j1", state: "done", result: { items: [] }, steps: [] };

  it("keeps the last finished compare per org, by username in any case", () => {
    const d = dir();
    expect(loadCompare(d, "admin@x.com")).toBeNull();
    expect(saveCompare(d, "Admin@X.com", done)).toBe(true);
    expect(loadCompare(d, "admin@x.com")).toEqual(done);
    expect(saveCompare(d, "admin@x.com", { ...done, jobId: "j2" })).toBe(true);
    expect(loadCompare(d, "admin@x.com")?.jobId).toBe("j2");
    expect(loadCompare(d, "other@x.com")).toBeNull();
  });

  it("refuses unfinished jobs and survives a broken file", () => {
    const d = dir();
    expect(saveCompare(d, "a", { jobId: "r", state: "running" })).toBe(false);
    expect(saveCompare(d, "", done)).toBe(false);
    saveCompare(d, "a", done);
    const [file] = fs.readdirSync(d);
    fs.writeFileSync(path.join(d, file), "{oops");
    expect(loadCompare(d, "a")).toBeNull();
  });

  it("says how old a result is", () => {
    const now = Date.parse("2026-12-02T12:00:00Z");
    expect(comparedAgo("2026-12-02T09:00:00Z", now)).toBe("Compared 3 h ago");
  });
});
