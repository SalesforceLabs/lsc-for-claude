import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/salesforce/cli.js", () => ({
  runSoqlQuery: vi.fn(),
  runToolingQuery: vi.fn(),
}));

const { runSoqlQuery } = await import("../../../src/salesforce/cli.js");
const { executeCheck } = await import("../../../src/validation/rules-executor.js");
const { getRuleById } = await import("../../../src/validation/rules-loader.js");
const { BUILTIN_CHECKS } = await import("../../../src/validation/builtin-checks.js");

type Row = Record<string, unknown>;
const ok = (records: Row[]) => Promise.resolve({ success: true, data: { totalSize: records.length, done: true, records } });

let stuck: Row[];
let activeByProfile: Row[];
let activeParent: Row[];

beforeEach(() => {
  activeParent = [];
  vi.mocked(runSoqlQuery).mockImplementation(((q: string) => {
    if (q.includes("Status IN ('New'")) return ok(stuck);
    if (q.includes("GROUP BY ProfileId")) return ok(activeByProfile);
    if (q.includes("ProfileId = null")) return ok(activeParent);
    return Promise.resolve({ success: false, error: "unexpected query" });
  }) as never);
});

const check = { type: "builtin" as const, name: "stuck-cache-jobs", expect: "none" };

describe("stuck-cache-jobs", () => {
  it("is what cache-002 runs", () => {
    expect(getRuleById("cache-002")?.check).toMatchObject({ type: "builtin", name: "stuck-cache-jobs" });
    expect(BUILTIN_CHECKS).toContain("stuck-cache-jobs");
  });

  it("passes with no stuck records", async () => {
    stuck = [];
    activeByProfile = [];
    expect((await executeCheck(check, "org")).passed).toBe(true);
  });

  it("ignores a stuck record whose profile has a newer active cache", async () => {
    stuck = [{ Id: "a1", Name: "CACHE-1", Status: "New", ProfileId: "p1", CreatedDate: "2026-01-05T10:00:00.000+0000" }];
    activeByProfile = [{ ProfileId: "p1", latest: "2026-02-01T10:00:00.000+0000" }];
    const out = await executeCheck(check, "org");
    expect(out.passed).toBe(true);
    expect(out.message).toContain("1 older record is");
  });

  it("flags a stuck record that nothing newer replaced", async () => {
    stuck = [
      { Id: "a1", Name: "CACHE-1", Status: "Processing", ProfileId: "p1", Profile: { Name: "Rep" }, CreatedDate: "2026-03-05T10:00:00.000+0000" },
      { Id: "a2", Name: "CACHE-2", Status: "New", ProfileId: "p2", CreatedDate: "2026-03-05T10:00:00.000+0000" },
    ];
    activeByProfile = [{ ProfileId: "p1", latest: "2026-02-01T10:00:00.000+0000" }];
    const out = await executeCheck(check, "org");
    expect(out.passed).toBe(false);
    expect(out.message).toMatch(/^2 metadata cache records have/);
    expect((out.details as { records: Row[] }).records[0].Name).toBe("CACHE-1 (Processing, Rep, started 2026-03-05)");
  });

  it("compares a publish's parent record with the newest active parent", async () => {
    stuck = [{ Id: "a1", Name: "JOB-1", Status: "New", ProfileId: null, CreatedDate: "2026-01-05T10:00:00.000+0000" }];
    activeByProfile = [];
    activeParent = [{ latest: "2026-01-06T10:00:00.000+0000" }];
    expect((await executeCheck(check, "org")).passed).toBe(true);
    activeParent = [{ latest: null }];
    expect((await executeCheck(check, "org")).passed).toBe(false);
  });

  it("can't check, rather than passing, when a read fails", async () => {
    stuck = [{ Id: "a1", Name: "CACHE-1", Status: "New", ProfileId: "p1", CreatedDate: "2026-01-05T10:00:00.000+0000" }];
    vi.mocked(runSoqlQuery).mockImplementation(((q: string) =>
      q.includes("Status IN ('New'") ? ok(stuck) : Promise.resolve({ success: false, error: "boom" })) as never);
    const out = await executeCheck(check, "org");
    expect(out.unavailable).toBe(true);
  });
});
