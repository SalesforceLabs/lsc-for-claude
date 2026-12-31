import { describe, expect, it } from "vitest";
import type { OrgContext, OrgIo, PricingSpec } from "../../../src/tools/om-pricing-setup.js";
import { applySetup, guardOrg, retireSetup, type WriteDeps } from "../../../src/tools/om-pricing-setup-write.js";

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const spec = (over: Partial<PricingSpec> = {}): PricingSpec => ({
  catalog: "Cat",
  pricebook: "PB",
  territory: "T1",
  fieldRepUsername: "rep@example.com",
  category: "Skin",
  products: [{ code: "P-1", name: "Cream", listPrice: 25, tiers: { method: "Range", bands: [[1, 99, 0], [100, 999999, 10]] } }],
  ...over,
});

const ctx = (over: Partial<OrgContext> = {}): OrgContext => ({
  isSandbox: true,
  catalogId: "cat1",
  pricebookId: "pb1",
  pricebookCcy: "USD",
  standardPbId: "std1",
  multiCurrency: false,
  currencies: { USD: 1 },
  corporateCcy: "USD",
  psmId: "psm1",
  territoryId: "ter1",
  repId: "rep1",
  repCcy: "USD",
  sharing: {},
  procedure: "Proc",
  versionId: "v",
  versionDefinitionId: "vd",
  schedules: { Range: { Id: "sr", Name: "Range sched", IsActive: true, EffectiveTo: null } },
  ...over,
});

const deps = (): WriteDeps => ({ sleep: async () => {}, saveBackup: async (n) => `/backup/${n}`, pollEveryMs: 1, pollLimitMs: 3 });

/** A small org that answers queries from state and records every write. */
function fakeOrg(opts: { tierRejects?: boolean; existingProduct?: boolean } = {}) {
  const writes: { method: string; path: string; body: Rec }[] = [];
  let ptaActive = false;
  const io: OrgIo = {
    query: async (q) => {
      if (/FROM Product2 WHERE ProductCode/.test(q)) return opts.existingProduct ? [{ Id: "prod1", ProductCode: "P-1", IsActive: true }] : [];
      if (/FROM Product2 WHERE Id/.test(q)) return [];
      if (/FROM ProductCategory WHERE/.test(q)) return [{ Id: "pc1" }];
      if (/FROM ProductTerritoryAvailability/.test(q) && /Purpose='Quote'/.test(q)) {
        const made = writes.some((w) => w.path.endsWith("ProductTerritoryAvailability"));
        if (!made) return [];
        return [{ Id: "pta1", ProductId: "prod1", Status: ptaActive ? "Active" : "Queued" }];
      }
      if (/FROM ProductTerrDtlAvailability/.test(q)) {
        ptaActive = true; // the platform activates after the first look
        return ptaActive && writes.some((w) => w.path.endsWith("ProductTerritoryAvailability")) ? [{ Id: "ptda1", ProdtTerritoryAvailabilityId: "pta1" }] : [];
      }
      if (/FROM PriceAdjustmentSchedule/.test(q)) return [{ Name: "Range sched", IsActive: true }];
      if (/FROM DecisionTable/.test(q)) return ["Price_Book_Entry_Decision_Table_v2", "Price_Adjustment_Tier_Decision_Table", "Tiered_Adjustment_Tier_Decision_Table"].map((n) => ({ DeveloperName: n, RefreshStatus: "Completed", LastModifiedDate: "2999-01-01T00:00:00.000+0000" }));
      return [];
    },
    rest: async (path, method = "GET", body) => {
      writes.push({ method, path, body: body as Rec });
      if (path === "/composite/sobjects") {
        const recs = (body as Rec).records as Rec[];
        if (opts.tierRejects && recs[0].attributes.type === "PriceAdjustmentTier" && !writes.some((w) => w.body?.IsActive === false)) {
          return [{ success: false, errors: [{ message: "schedule is active" }] }] as never;
        }
        return recs.map((_, i) => ({ success: true, id: `${recs[0].attributes.type}${i}` })) as never;
      }
      return { id: "new1" } as never;
    },
  };
  return { io, writes };
}

describe("guardOrg", () => {
  it("blocks a non-sandbox org unless it is confirmed as test", () => {
    expect(() => guardOrg(false)).toThrow(/not a sandbox/);
    expect(() => guardOrg(false, "test")).not.toThrow();
    expect(() => guardOrg(true)).not.toThrow();
  });
});

describe("applySetup", () => {
  it("writes nothing on a production org", async () => {
    const { io, writes } = fakeOrg();
    await expect(applySetup(spec(), ctx({ isSandbox: false }), io, {}, deps())).rejects.toThrow(/not a sandbox/);
    expect(writes).toEqual([]);
  });

  it("refuses on plan conflicts before any write", async () => {
    const { io, writes } = fakeOrg();
    const inactive: OrgIo = { ...io, query: async (q) => (/FROM Product2 WHERE ProductCode/.test(q) ? [{ Id: "p", ProductCode: "P-1", IsActive: false }] : io.query(q)) };
    await expect(applySetup(spec(), ctx(), inactive, {}, deps())).rejects.toThrow(/inactive/);
    expect(writes).toEqual([]);
  });

  it("creates products, price entries, alignment, shares and tiers in order, then refreshes decision tables", async () => {
    const { io, writes } = fakeOrg();
    const out = await applySetup(spec(), ctx(), io, {}, deps());
    const types = writes.filter((w) => w.path === "/composite/sobjects").map((w) => w.body.records[0].attributes.type);
    expect(types).toEqual(["Product2", "ProductSellingModelOption", "ProductCategoryProduct", "PricebookEntry", "PricebookEntry", "ProductTerrDtlAvailabilityShare", "PriceAdjustmentTier"]);
    expect(writes.some((w) => w.path === "/sobjects/ProductTerritoryAvailability" && w.body.Status === "Queued")).toBe(true);
    expect(writes.at(-1)?.path).toBe("/actions/standard/refreshDecisionTable");
    expect(out).toMatch(/Backup saved to \/backup\//);
    expect(out).toMatch(/not regenerated/);
    expect(writes.some((w) => w.method !== "POST" && w.method !== "PATCH")).toBe(false);
  });

  it("stops with Blocked when the tier insert is rejected and toggling was not consented", async () => {
    const { io, writes } = fakeOrg({ tierRejects: true });
    await expect(applySetup(spec(), ctx(), io, {}, deps())).rejects.toThrow(/allowScheduleToggle/);
    expect(writes.some((w) => w.body?.IsActive === false)).toBe(false);
  });

  it("toggles the schedule and always reactivates it when consented", async () => {
    const { io, writes } = fakeOrg({ tierRejects: true });
    await applySetup(spec(), ctx(), io, { allowScheduleToggle: true }, deps());
    const toggles = writes.filter((w) => w.path === "/sobjects/PriceAdjustmentSchedule/sr").map((w) => w.body.IsActive);
    expect(toggles).toEqual([false, true]);
  });
});

describe("retireSetup", () => {
  const retireIo = (): { io: OrgIo; writes: { method: string; path: string; body: Rec }[] } => {
    const { writes } = fakeOrg();
    const io: OrgIo = {
      query: async (q) => {
        if (/FROM Product2 WHERE ProductCode/.test(q)) return [{ Id: "prod1", ProductCode: "P-1", IsActive: true }];
        if (/FROM PriceAdjustmentTier/.test(q)) return [{ Id: "t1", PriceAdjustmentScheduleId: "sr" }];
        if (/FROM PricebookEntry/.test(q)) return [{ Id: "e1" }, { Id: "e2" }];
        if (/FROM PriceAdjustmentSchedule/.test(q)) return [{ Id: "sr", Name: "Range sched", IsActive: true }];
        if (/FROM DecisionTable/.test(q)) return ["a", "b", "c"].map(() => ({ DeveloperName: "x", RefreshStatus: "Completed", LastModifiedDate: "2999-01-01T00:00:00.000+0000" })).map((r, i) => ({ ...r, DeveloperName: ["Price_Book_Entry_Decision_Table_v2", "Price_Adjustment_Tier_Decision_Table", "Tiered_Adjustment_Tier_Decision_Table"][i] }));
        return [];
      },
      rest: async (path, method = "GET", body) => {
        writes.push({ method, path, body: body as Rec });
        return path === "/composite/sobjects" ? (((body as Rec).records as Rec[]).map(() => ({ success: true, id: "x" })) as never) : ({} as never);
      },
    };
    return { io, writes };
  };

  it("end-dates tiers and deactivates entries and products, never deleting", async () => {
    const { io, writes } = retireIo();
    const out = await retireSetup(["P-1"], true, io, {}, deps());
    const types = writes.filter((w) => w.path === "/composite/sobjects").map((w) => w.body.records[0].attributes.type);
    expect(types).toEqual(["PriceAdjustmentTier", "PricebookEntry", "Product2"]);
    expect(writes.some((w) => (w.method as string) === "DELETE")).toBe(false);
    expect(out).toMatch(/Nothing was deleted/);
  });

  it("refuses unknown codes and production orgs", async () => {
    const { io } = retireIo();
    await expect(retireSetup(["P-1"], false, io, {}, deps())).rejects.toThrow(/not a sandbox/);
    const none: OrgIo = { ...io, query: async () => [] };
    await expect(retireSetup(["NOPE"], true, none, {}, deps())).rejects.toThrow(/not found/);
  });
});
