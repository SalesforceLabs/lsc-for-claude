import { describe, expect, it } from "vitest";
import {
  Blocked,
  buildPlan,
  discover,
  expectedNetUnit,
  priceIn,
  simulate,
  simulationCases,
  validateSpec,
  verify,
  type OrgContext,
  type OrgIo,
  type PricingSpec,
} from "../../../src/tools/om-pricing-setup.js";

const spec = (over: Partial<PricingSpec> = {}): PricingSpec => ({
  catalog: "Cat",
  pricebook: "PB",
  territory: "T1",
  fieldRepUsername: "rep@example.com",
  category: "Skin",
  products: [
    {
      code: "P-1",
      name: "Cream",
      listPrice: 25,
      tiers: {
        method: "Range",
        bands: [
          [1, 99, 0],
          [100, 999999, 10],
        ],
      },
    },
  ],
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
  versionId: "11Vxx0000000001",
  versionDefinitionId: "0k1xx0000000001",
  schedules: { Range: { Id: "sr", Name: "Range sched", IsActive: true, EffectiveTo: null } },
  context: { id: "cd", name: "Ctx", mappingId: "map1" },
  ...over,
});

/** An org that answers a query by the first matching [pattern, rows] pair. */
const fakeIo = (queries: [RegExp, unknown[]][], rest: (path: string) => unknown = () => ({})): OrgIo => ({
  query: async (q) => (queries.find(([re]) => re.test(q))?.[1] ?? []) as never,
  rest: async (path) => rest(path) as never,
});

describe("validateSpec", () => {
  it("accepts a good spec", () => expect(validateSpec(spec())).toEqual([]));
  it("flags a gap, a closed top band and a bad percent", () => {
    const s = spec();
    s.products[0].tiers!.bands = [
      [1, 10, 0],
      [20, 500, 120],
    ];
    const errs = validateSpec(s).join("\n");
    expect(errs).toContain("gap/overlap");
    expect(errs).toContain("percent must be");
    expect(errs).toContain("last band must end at 999999");
  });
  it("flags duplicate codes, a missing price and a first band not at 1", () => {
    const s = spec();
    s.products.push({ code: "P-1", name: "X", listPrice: 0, tiers: { method: "Slab", bands: [[5, 999999, 1]] } });
    const errs = validateSpec(s).join("\n");
    expect(errs).toContain("duplicate product codes");
    expect(errs).toContain("listPrice must be > 0");
    expect(errs).toContain("first band must start at 1");
  });
});

describe("expectedNetUnit", () => {
  const bands: [number, number, number][] = [
    [1, 99, 0],
    [100, 999999, 10],
  ];
  it("Range uses the band the quantity falls in", () => {
    expect(expectedNetUnit(25, "Range", bands, 99)).toBe(25);
    expect(expectedNetUnit(25, "Range", bands, 120)).toBe(22.5);
  });
  it("Slab is the weighted average over the bands", () => {
    expect(expectedNetUnit(25, "Slab", bands, 120)).toBe(24.56);
  });
  it("is list price with no tiers", () => expect(expectedNetUnit(25, undefined, [], 5)).toBe(25));
});

describe("priceIn", () => {
  it("converts by the org rates, relative to the price book currency", () => {
    const c = ctx({ currencies: { USD: 1, EUR: 0.9 } });
    expect(priceIn("EUR", 100, c)).toBe(90);
  });
});

describe("simulationCases", () => {
  it("covers every band edge, the top band at its lower bound only", () => {
    expect(simulationCases(spec()).map((k) => k.qty)).toEqual([1, 99, 100]);
  });
});

describe("buildPlan", () => {
  const pq = (rows: unknown[]) => [/FROM Product2 WHERE ProductCode/, rows] as [RegExp, unknown[]];

  it("plans everything as create for a new product", async () => {
    const plan = await buildPlan(spec(), ctx(), fakeIo([pq([])]));
    expect(plan.rows[0]).toMatchObject({ product: "create", psmo: "create", category: "create", ptaQuote: "create" });
    expect(plan.rows[0].tiers).toContain("create 2 on Range sched");
    expect(plan.category).toEqual({ name: "Skin", action: "create" });
    expect(plan.conflicts).toEqual([]);
  });

  it("refuses a different price and different tiers unless told to replace", async () => {
    const io = fakeIo([
      pq([{ Id: "p1", ProductCode: "P-1", IsActive: true }]),
      [/FROM PricebookEntry/, [{ Pricebook2Id: "std1", Product2Id: "p1", CurrencyIsoCode: "USD", UnitPrice: 20, IsActive: true }]],
      [/FROM PriceAdjustmentTier/, [{ Product2Id: "p1", PriceAdjustmentScheduleId: "sr", LowerBound: 1, UpperBound: 999999, TierValue: 5, EffectiveTo: null }]],
    ]);
    const plan = await buildPlan(spec(), ctx(), io);
    expect(plan.rows[0].tiers).toBe("CONFLICT");
    expect(plan.conflicts.join("\n")).toContain("org price 20 vs requested 25");
    const replaced = await buildPlan(spec({ replaceTiers: true, updatePrices: true }), ctx(), io);
    expect(replaced.rows[0].tiers).toContain("replace");
    expect(replaced.conflicts).toEqual([]);
  });

  it("reuses tiers that already match and flags a rep currency mismatch", async () => {
    const io = fakeIo([
      pq([{ Id: "p1", ProductCode: "P-1", IsActive: true }]),
      [/FROM PriceAdjustmentTier/, [
        { Product2Id: "p1", PriceAdjustmentScheduleId: "sr", LowerBound: 1, UpperBound: 99, TierValue: 0, EffectiveTo: null },
        { Product2Id: "p1", PriceAdjustmentScheduleId: "sr", LowerBound: 100, UpperBound: 999999, TierValue: 10, EffectiveTo: null },
      ]],
    ]);
    const plan = await buildPlan(spec(), ctx({ repCcy: "EUR" }), io);
    expect(plan.rows[0].tiers).toBe("reuse");
    expect(plan.conflicts[0]).toContain("rep default currency EUR");
  });

  it("flags an inactive product", async () => {
    const plan = await buildPlan(spec(), ctx(), fakeIo([pq([{ Id: "p1", ProductCode: "P-1", IsActive: false }])]));
    expect(plan.conflicts[0]).toContain("inactive");
  });
});

describe("simulate", () => {
  it("compares each simulated net unit price with the expected one", async () => {
    let body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const io: OrgIo = {
      query: async () => [{ Id: "p1", ProductCode: "P-1" }],
      rest: async (_p, _m, b) => {
        body = b;
        const items = body.contextInput.value.SalesTransaction[0].SalesTransactionItem;
        const price = [25, 25, 22.5];
        return {
          simulationResults: [{ contextValue: { SalesTransaction: [{ SalesTransactionItem: items.map((i: any, n: number) => ({ LineItem: i.LineItem, NetUnitPrice: n === 2 ? 23 : price[n] })) }] } }],
        };
      },
    };
    const res = await simulate(spec(), ctx(), io);
    expect(res.map((r) => r.ok)).toEqual([true, true, false]);
    expect(body.contextInput.contextMappingId).toBe("map1");
    expect(body.contextInput.value.SalesTransaction[0].SalesTransactionItem[0].LineItem).toBe("0QL000000000001GAA");
  });

  it("is blocked when a product is not in the org yet", async () => {
    await expect(simulate(spec(), ctx(), fakeIo([]))).rejects.toThrow("not in the org yet");
  });
});

describe("verify", () => {
  it("reports a missing product and the cache status", async () => {
    const res = await verify(ctx(), ["P-9"], fakeIo([[/LifeSciMobileMetadataRecord/, [{ Status: "Active" }]]]));
    expect(res.rows[0].checks[0]).toMatchObject({ name: "product exists", ok: false });
    expect(res.cache).toBe("Active");
  });

  it("fails a product with no alignments and passes active price entries", async () => {
    const io = fakeIo([
      [/FROM Product2/, [{ Id: "p1", ProductCode: "P-1", IsActive: true }]],
      [/FROM PricebookEntry/, [
        { Pricebook2Id: "std1", CurrencyIsoCode: "USD", IsActive: true, ProductSellingModelId: "psm1" },
        { Pricebook2Id: "pb1", CurrencyIsoCode: "USD", IsActive: true, ProductSellingModelId: "psm1" },
      ]],
    ]);
    const { rows } = await verify(ctx(), ["P-1"], io);
    const by = Object.fromEntries(rows[0].checks.map((k) => [k.name, k.ok]));
    expect(by["standard entry USD active+PSM"]).toBe(true);
    expect(by["custom entry USD active+PSM"]).toBe(true);
    expect(by["Quote PTA active"]).toBe(false);
    expect(by["tiers with empty dates (must be 0)"]).toBe(true);
  });
});

describe("query input validation", () => {
  it("refuses product codes carrying quotes or SOQL fragments before any query runs", async () => {
    const queries: string[] = [];
    const io = fakeIo([]);
    const spy: OrgIo = { ...io, query: async (q: string) => { queries.push(q); return io.query(q); } };
    await expect(verify(ctx(), ["P-1' OR Name!=''"], spy)).rejects.toBeInstanceOf(Blocked);
    expect(queries).toEqual([]);
  });

  it("refuses a non-Id value where a record Id is interpolated", async () => {
    const io = fakeIo([[/FROM Product2/, [{ Id: "p1' OR '1'='1", ProductCode: "P-1", IsActive: true }]]]);
    await expect(verify(ctx(), ["P-1"], io)).rejects.toBeInstanceOf(Blocked);
  });
});

describe("discover", () => {
  it("blocks when the price book is inactive", async () => {
    const io = fakeIo([
      [/FROM Organization/, [{ IsSandbox: true }]],
      [/FROM ProductCatalog/, [{ Id: "cat1" }]],
      [/FROM Pricebook2 WHERE Name/, [{ Id: "pb1", IsActive: false }]],
    ]);
    await expect(discover(spec(), io)).rejects.toThrow("must exist once and be active");
  });
});
