import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { validateOrgConnection } from "../salesforce/auth.js";
import { apiRequest, dataPath, runSoqlQuery } from "../salesforce/cli.js";

/**
 * Order Management pricing setup, read-only half: plan, simulate, verify.
 *
 * Release 264 features only: products, list prices, price book entries, category
 * links, Quote/Visit product alignments, and Range/Slab volume tiers. Nothing here
 * writes to the org. See knowledge/modules/order-management/
 * release-264-order-management-pricing-setup-recipes.md.
 */

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The two calls the engine needs, so tests can supply an org. */
export interface OrgIo {
  query(soql: string): Promise<Rec[]>;
  rest(path: string, method?: "GET" | "PATCH" | "POST", body?: unknown): Promise<Rec>;
}

export type Band = [number, number, number];
export interface ProductSpec {
  code: string;
  name: string;
  listPrice: number;
  inAssortment?: boolean;
  priority?: boolean;
  tiers?: { method: "Range" | "Slab"; bands: Band[] };
}
export interface PricingSpec {
  catalog: string;
  pricebook: string;
  territory: string;
  fieldRepUsername: string;
  category?: string;
  assortment?: string;
  updatePrices?: boolean;
  replaceTiers?: boolean;
  dates?: { tierFrom?: string; tierTo?: string };
  products: ProductSpec[];
}

export interface OrgContext {
  isSandbox: boolean;
  catalogId: string;
  pricebookId: string;
  pricebookCcy: string | null;
  standardPbId: string;
  multiCurrency: boolean;
  currencies: Record<string, number>;
  corporateCcy: string | null;
  psmId: string;
  territoryId: string;
  repId: string;
  repCcy: string | null;
  sharing: Record<string, string>;
  procedure: string;
  versionId: string;
  versionDefinitionId: string;
  schedules: Record<string, Rec>;
  context?: { id: string; name: string; mappingId: string | null };
  assortmentId?: string;
}

export class Blocked extends Error {}

const MAX_UPPER = 999999;
// Allow-list instead of escaping: names, codes and usernames from the spec never carry quotes or backslashes.
const SAFE_VALUE = /^[\p{L}\p{N} _.,:@()&+/#-]+$/u;
const SALESFORCE_ID = /^[A-Za-z0-9]{1,18}$/;
export const esc = (s: string): string => {
  if (!SAFE_VALUE.test(s)) throw new Blocked(`Unsupported characters in "${s}". Use letters, digits, spaces and _ . , : @ ( ) & + / # - only.`);
  return s;
};
export const sid = (id: string): string => {
  if (!SALESFORCE_ID.test(id)) throw new Blocked(`"${id}" is not a Salesforce record Id.`);
  return id;
};
export const inList = (ids: string[]) => (ids.length ? `(${ids.map((i) => `'${esc(i)}'`).join(",")})` : "('')");
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------- spec

/** Every problem with a spec, in plain words; empty when it is fine. */
export function validateSpec(spec: PricingSpec): string[] {
  const errs: string[] = [];
  for (const k of ["catalog", "pricebook", "territory", "fieldRepUsername"] as const) {
    if (!spec[k]) errs.push(`spec.${k} is required`);
  }
  if (!spec.products?.length) errs.push("spec.products is required");
  const codes = (spec.products ?? []).map((p) => p.code);
  if (new Set(codes).size !== codes.length) errs.push("duplicate product codes in spec");
  for (const p of spec.products ?? []) {
    const tag = p.code || "?";
    if (!p.code) errs.push(`${tag}: code is required`);
    if (!p.name) errs.push(`${tag}: name is required`);
    if (!(p.listPrice > 0)) errs.push(`${tag}: listPrice must be > 0`);
    if (!p.tiers) continue;
    errs.push(...validateTiers(tag, p.tiers));
  }
  return errs;
}

function validateTiers(tag: string, t: NonNullable<ProductSpec["tiers"]>): string[] {
  const errs: string[] = [];
  if (t.method !== "Range" && t.method !== "Slab") errs.push(`${tag}: tiers.method must be Range or Slab`);
  if (!t.bands?.length) return [...errs, `${tag}: tiers.bands is empty`];
  let prevUpper: number | null = null;
  t.bands.forEach(([lo, up, pct], i) => {
    const n = i + 1;
    if (!Number.isInteger(lo) || !Number.isInteger(up)) errs.push(`${tag} band ${n}: bounds must be whole units`);
    if (lo < 1 || up < lo) errs.push(`${tag} band ${n}: need 1 <= lower <= upper`);
    if (i === 0 && lo !== 1) errs.push(`${tag}: first band must start at 1`);
    if (prevUpper !== null && lo !== prevUpper + 1) {
      errs.push(`${tag} band ${n}: gap/overlap (previous upper ${prevUpper}, this lower ${lo})`);
    }
    if (!(pct >= 0 && pct < 100)) errs.push(`${tag} band ${n}: percent must be 0..99.99`);
    prevUpper = up;
  });
  if (t.bands[t.bands.length - 1][1] !== MAX_UPPER) {
    errs.push(`${tag}: last band must end at ${MAX_UPPER} (open-ended top band)`);
  }
  return errs;
}

/** Net unit price the pricing procedure should return for a quantity. */
export function expectedNetUnit(
  listPrice: number,
  method: "Range" | "Slab" | undefined,
  bands: Band[],
  qty: number
): number {
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  if (!method) return round2(listPrice);
  if (method === "Range") {
    const hit = bands.find(([lo, up]) => lo <= qty && qty <= up);
    return round2(hit ? listPrice * (1 - hit[2] / 100) : listPrice);
  }
  let total = 0;
  for (const [lo, up, pct] of bands) {
    total += Math.max(0, Math.min(qty, up) - lo + 1) * listPrice * (1 - pct / 100);
  }
  return round2(total / qty);
}

/** List price in another currency, by the org's conversion rates. */
export function priceIn(ccy: string, base: number, c: OrgContext): number {
  const baseCcy = c.pricebookCcy ?? c.corporateCcy ?? "USD";
  const rate = c.currencies[ccy] / (c.currencies[baseCcy] ?? 1);
  return Math.round((base * rate + Number.EPSILON) * 100) / 100;
}

// ---------------------------------------------------------------- discover

async function one(io: OrgIo, soql: string, what: string, expectCount = 1): Promise<Rec[]> {
  const rows = await io.query(soql);
  if (rows.length !== expectCount) throw new Blocked(`${what} found ${rows.length} times (need exactly ${expectCount})`);
  return rows;
}

function collectScheduleIds(node: unknown, out: Record<string, string>): void {
  if (Array.isArray(node)) return node.forEach((v) => collectScheduleIds(v, out));
  if (!node || typeof node !== "object") return;
  const o = node as Rec;
  if (o.variableType === "Constant" && String(o.name ?? "").endsWith("ScheduleId")) out[o.name] = o.defaultValue;
  Object.values(o).forEach((v) => collectScheduleIds(v, out));
}

/** Read the org facts every other step needs. Throws Blocked when the org can't take this setup. */
export async function discover(spec: PricingSpec, io: OrgIo): Promise<OrgContext> {
  const org = (await io.query("SELECT Id, IsSandbox FROM Organization"))[0];
  const [cat] = await one(io, `SELECT Id FROM ProductCatalog WHERE Name='${esc(spec.catalog)}'`, `catalog '${spec.catalog}'`);
  const pbs = await io.query(`SELECT Id, IsActive, CurrencyIsoCode FROM Pricebook2 WHERE Name='${esc(spec.pricebook)}'`);
  if (pbs.length !== 1 || !pbs[0].IsActive) throw new Blocked(`price book '${spec.pricebook}' must exist once and be active`);
  const std = (await io.query("SELECT Id, IsActive FROM Pricebook2 WHERE IsStandard=true"))[0];
  if (!std?.IsActive) throw new Blocked("Standard Price Book is inactive");
  let ccys: Rec[] = [];
  try {
    ccys = await io.query("SELECT IsoCode, ConversionRate, IsCorporate FROM CurrencyType WHERE IsActive=true");
  } catch {
    ccys = []; // single-currency org: the object does not exist
  }
  const pbCcy: string | null = pbs[0].CurrencyIsoCode ?? null;
  const psm = await io.query("SELECT Id FROM ProductSellingModel WHERE SellingModelType='OneTime' AND Status='Active'");
  if (!psm.length) throw new Blocked("no active OneTime ProductSellingModel");
  const [terr] = await one(
    io,
    `SELECT Id FROM Territory2 WHERE Name='${esc(spec.territory)}' OR DeveloperName='${esc(spec.territory)}'`,
    `territory '${spec.territory}'`
  );
  const [rep] = await one(
    io,
    `SELECT Id, DefaultCurrencyIsoCode FROM User WHERE Username='${esc(spec.fieldRepUsername)}'`,
    "field rep user"
  );
  const sharing = await io.query(
    "SELECT QualifiedApiName, InternalSharingModel FROM EntityDefinition WHERE QualifiedApiName IN " +
      "('ProductTerritoryAvailability','ProductTerrDtlAvailability','ProductCatalog')"
  );
  const proc = (await io.rest("/setup/org/values/QOCAL_PRICING_PROCEDURE"))?.stringValue as string | undefined;
  if (!proc) throw new Blocked("org has no default pricing procedure (QOCAL_PRICING_PROCEDURE is empty)");
  const [ver] = await one(
    io,
    `SELECT Id FROM ExpressionSetVersion WHERE ExpressionSet.ApiName='${esc(proc)}' AND IsActive=true`,
    `active versions of procedure ${proc}`
  );
  const versionDefinitionId = "0k1" + String(ver.Id).slice(3);
  const vd = await io.rest(`/connect/omnistudio/evaluation-services/version-definitions/${versionDefinitionId}`);
  const schedIds: Record<string, string> = {};
  collectScheduleIds(vd, schedIds);
  const ids = Object.values(schedIds).filter(Boolean);
  if (!ids.length) throw new Blocked("active procedure version has no *ScheduleId constants; tiers would not be read");
  const scheds = await io.query(
    "SELECT Id, Name, IsActive, ScheduleType, AdjustmentMethod, EffectiveFrom, EffectiveTo " +
      `FROM PriceAdjustmentSchedule WHERE Id IN ${inList(ids)}`
  );
  const schedules: Record<string, Rec> = {};
  for (const s of scheds) {
    if (s.ScheduleType === "Volume" && (s.AdjustmentMethod === "Range" || s.AdjustmentMethod === "Slab")) {
      schedules[s.AdjustmentMethod] = s;
    }
  }
  const c: OrgContext = {
    isSandbox: !!org?.IsSandbox,
    catalogId: cat.Id,
    pricebookId: pbs[0].Id,
    pricebookCcy: pbCcy,
    standardPbId: std.Id,
    multiCurrency: ccys.length > 0,
    currencies: ccys.length ? Object.fromEntries(ccys.map((x) => [x.IsoCode, x.ConversionRate])) : { [pbCcy ?? "USD"]: 1 },
    corporateCcy: ccys.find((x) => x.IsCorporate)?.IsoCode ?? pbCcy,
    psmId: psm[0].Id,
    territoryId: terr.Id,
    repId: rep.Id,
    repCcy: rep.DefaultCurrencyIsoCode ?? null,
    sharing: Object.fromEntries(sharing.map((s) => [s.QualifiedApiName, s.InternalSharingModel])),
    procedure: proc,
    versionId: ver.Id,
    versionDefinitionId,
    schedules,
  };
  c.context = await discoverContext(io, vd);
  if (spec.assortment) {
    const [a] = await one(io, `SELECT Id FROM Assortment WHERE Name='${esc(spec.assortment)}'`, `assortment '${spec.assortment}'`);
    c.assortmentId = a.Id;
  }
  return c;
}

async function discoverContext(io: OrgIo, vd: Rec): Promise<OrgContext["context"]> {
  let ctx: Rec | undefined = (vd?.contextDefinitions as Rec[] | undefined)?.at(-1);
  if (!ctx) {
    const cds = await io.query("SELECT Id, DeveloperName FROM ContextDefinition");
    ctx = cds.length === 1 ? { id: cds[0].Id, name: cds[0].DeveloperName } : undefined;
  }
  if (!ctx) return undefined;
  const id = ctx.id ?? ctx.contextDefinitionId;
  const name = ctx.name ?? ctx.developerName;
  const cd = await io.rest(`/connect/context-definitions/${id}`);
  let mappingId: string | null = null;
  for (const v of (cd?.contextDefinitionVersionList as Rec[]) ?? []) {
    for (const m of (v.contextMappings as Rec[]) ?? []) {
      if (m.name === "SalesTransaction") mappingId = m.contextMappingId;
    }
  }
  return { id, name, mappingId };
}

// ---------------------------------------------------------------- plan

export interface PlanRow {
  code: string;
  name: string;
  listPrice: number;
  product: string;
  psmo: string;
  category: string;
  pbe: { book: "std" | "custom"; ccy: string; price: number; action: string }[];
  ptaQuote: string;
  assortment: string;
  ptaVisit: string;
  tiers: string;
}
export interface Plan {
  rows: PlanRow[];
  category?: { name: string; action: string };
  conflicts: string[];
}

async function planData(spec: PricingSpec, c: OrgContext, io: OrgIo, pids: string[]) {
  const cats = spec.category
    ? await io.query(`SELECT Id FROM ProductCategory WHERE Name='${esc(spec.category)}' AND CatalogId='${sid(c.catalogId)}'`)
    : [];
  const catId: string | undefined = cats[0]?.Id;
  const [psmo, pcp, pbes, ptas, aps, tiers] = await Promise.all([
    io.query(`SELECT Product2Id FROM ProductSellingModelOption WHERE ProductSellingModelId='${sid(c.psmId)}' AND Product2Id IN ${inList(pids)}`),
    catId
      ? io.query(`SELECT ProductId FROM ProductCategoryProduct WHERE ProductCategoryId='${sid(catId)}' AND ProductId IN ${inList(pids)}`)
      : Promise.resolve([]),
    io.query(
      "SELECT Id, Pricebook2Id, Product2Id, CurrencyIsoCode, UnitPrice, IsActive FROM PricebookEntry " +
        `WHERE Product2Id IN ${inList(pids)} AND Pricebook2Id IN ('${sid(c.standardPbId)}','${sid(c.pricebookId)}')`
    ),
    io.query(
      "SELECT Id, ProductId, Purpose, Status FROM ProductTerritoryAvailability " +
        `WHERE TerritoryId='${sid(c.territoryId)}' AND ProductId IN ${inList(pids)}`
    ),
    c.assortmentId
      ? io.query(`SELECT ProductId FROM AssortmentProduct WHERE AssortmentId='${sid(c.assortmentId)}' AND ProductId IN ${inList(pids)}`)
      : Promise.resolve([]),
    io.query(
      "SELECT Id, PriceAdjustmentScheduleId, Product2Id, LowerBound, UpperBound, TierValue, EffectiveFrom, EffectiveTo " +
        `FROM PriceAdjustmentTier WHERE Product2Id IN ${inList(pids)}`
    ),
  ]);
  return { catId, psmo, pcp, pbes, ptas, aps, tiers };
}

type PlanData = Awaited<ReturnType<typeof planData>>;

function tierAction(p: ProductSpec, pid: string | undefined, spec: PricingSpec, c: OrgContext, d: PlanData, conflicts: string[]): string {
  const t = p.tiers;
  if (!t) return "none";
  const sched = c.schedules[t.method];
  if (!sched) {
    conflicts.push(`${p.code}: active procedure has no ${t.method} Volume schedule`);
    return "none";
  }
  const now = nowIso();
  const mine = d.tiers.filter(
    (x) => x.Product2Id === pid && x.PriceAdjustmentScheduleId === sched.Id && (x.EffectiveTo == null || x.EffectiveTo > now)
  );
  const key = (a: number[]) => a.join("|");
  const want = t.bands.map((b) => [Number(b[0]), Number(b[1]), Number(b[2])]).sort((a, b) => a[0] - b[0]);
  const have = mine
    .map((x) => [Number(x.LowerBound), Number(x.UpperBound), Number(x.TierValue)])
    .sort((a, b) => a[0] - b[0]);
  if (d.tiers.some((x) => x.Product2Id === pid && x.PriceAdjustmentScheduleId !== sched.Id)) {
    conflicts.push(`${p.code} already has tiers on another schedule; one schedule per product`);
  }
  if (!mine.length) return `create ${want.length} on ${sched.Name} (${t.method})`;
  if (want.map(key).join(";") === have.map(key).join(";")) return "reuse";
  if (spec.replaceTiers) return `replace: end-date ${mine.length}, create ${want.length}`;
  conflicts.push(`${p.code}: org tiers ${JSON.stringify(have)} differ from requested ${JSON.stringify(want)} (set replaceTiers=true)`);
  return "CONFLICT";
}

function pbeActions(p: ProductSpec, pid: string | undefined, spec: PricingSpec, c: OrgContext, d: PlanData, conflicts: string[]) {
  const out: PlanRow["pbe"] = [];
  for (const ccy of Object.keys(c.currencies).sort()) {
    const price = priceIn(ccy, p.listPrice, c);
    for (const [book, tag] of [[c.standardPbId, "std"], [c.pricebookId, "custom"]] as const) {
      const e = d.pbes.find((r) => r.Pricebook2Id === book && r.Product2Id === pid && r.CurrencyIsoCode === ccy);
      let action = "reuse";
      if (!e) action = "create";
      else if (Math.abs(Number(e.UnitPrice) - price) > 0.004) {
        action = spec.updatePrices ? `update ${e.UnitPrice}->${price}` : "CONFLICT";
        if (action === "CONFLICT") {
          conflicts.push(`${p.code} ${tag} ${ccy}: org price ${e.UnitPrice} vs requested ${price} (set updatePrices=true to change)`);
        }
      } else if (!e.IsActive) action = "activate";
      out.push({ book: tag, ccy, price, action });
    }
  }
  return out;
}

/** Compare the spec with the org and say, per product, what an apply would reuse, create or refuse. */
export async function buildPlan(spec: PricingSpec, c: OrgContext, io: OrgIo): Promise<Plan> {
  const conflicts: string[] = [];
  const prods = await io.query(
    `SELECT Id, ProductCode, IsActive FROM Product2 WHERE ProductCode IN (${spec.products.map((p) => `'${esc(p.code)}'`).join(",")})`
  );
  const byCode = new Map(prods.map((r) => [r.ProductCode as string, r]));
  const pids = prods.map((r) => r.Id as string);
  const d = await planData(spec, c, io, pids);
  const rows: PlanRow[] = spec.products.map((p) => {
    const ex = byCode.get(p.code);
    const pid: string | undefined = ex?.Id;
    if (ex && !ex.IsActive) conflicts.push(`${p.code} exists but is inactive: reactivate it outside this setup, or pick a new code`);
    const inAssort = !!c.assortmentId && p.inAssortment !== false;
    const hasPta = (purpose: string) => d.ptas.some((r) => r.ProductId === pid && r.Purpose === purpose);
    return {
      code: p.code,
      name: p.name,
      listPrice: p.listPrice,
      product: ex ? "reuse" : "create",
      psmo: d.psmo.some((r) => r.Product2Id === pid) ? "reuse" : "create",
      category: spec.category ? (d.pcp.some((r) => r.ProductId === pid) ? "reuse" : "create") : "skip",
      pbe: pbeActions(p, pid, spec, c, d, conflicts),
      ptaQuote: hasPta("Quote") ? "reuse" : "create",
      assortment: inAssort ? (d.aps.some((r) => r.ProductId === pid) ? "reuse" : "create") : "skip",
      ptaVisit: inAssort ? (hasPta("Visit") ? "reuse" : "create") : "skip",
      tiers: tierAction(p, pid, spec, c, d, conflicts),
    };
  });
  const tierTo = (spec.dates?.tierTo ?? "2099-12-31T00:00:00.000Z").slice(0, 10);
  for (const s of Object.values(c.schedules)) {
    if (tierTo > String(s.EffectiveTo ?? "9999").slice(0, 10)) conflicts.push(`tier end date is after schedule ${s.Name} end date`);
  }
  if (c.repCcy && c.pricebookCcy && c.repCcy !== c.pricebookCcy) {
    conflicts.push(`rep default currency ${c.repCcy} differs from price book currency ${c.pricebookCcy} (Add Products filters by it)`);
  }
  const category = spec.category ? { name: spec.category, action: d.catId ? "reuse" : "create" } : undefined;
  return { rows, category, conflicts };
}

export function renderPlan(spec: PricingSpec, c: OrgContext, plan: Plan, org: string): string {
  const lines = [
    `# Pricing setup plan for ${org}`,
    "",
    `Procedure \`${c.procedure}\` · price book \`${spec.pricebook}\` · territory \`${spec.territory}\` · currencies ${Object.keys(c.currencies).sort().join(", ")} · ${c.isSandbox ? "sandbox" : "NOT a sandbox"}`,
    "",
  ];
  if (plan.category) lines.push(`Category '${plan.category.name}': **${plan.category.action}**`, "");
  lines.push("| Code | Name | List | Product | Selling model | Category | Price entries | Quote PTA | Assortment | Visit PTA | Tiers |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of plan.rows) {
    const counts: Record<string, number> = {};
    for (const e of r.pbe) counts[e.action.split(" ")[0]] = (counts[e.action.split(" ")[0]] ?? 0) + 1;
    const pbe = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ");
    lines.push(`| ${r.code} | ${r.name} | ${r.listPrice} | ${r.product} | ${r.psmo} | ${r.category} | ${pbe} | ${r.ptaQuote} | ${r.assortment} | ${r.ptaVisit} | ${r.tiers} |`);
  }
  lines.push("");
  if (plan.conflicts.length) lines.push("## Conflicts (an apply would refuse)", ...plan.conflicts.map((x) => `- ${x}`));
  else lines.push("No conflicts.");
  lines.push("", "Products, prices, categories and tiers are data: sync the iPad afterwards. No mobile metadata cache regeneration is needed.");
  return lines.join("\n");
}

// ---------------------------------------------------------------- simulate

export interface SimCase {
  code: string;
  qty: number;
  expected: number;
}

export function simulationCases(spec: PricingSpec): SimCase[] {
  const cases: SimCase[] = [];
  for (const p of spec.products) {
    const bands = p.tiers?.bands ?? [];
    const qtys = [...new Set(bands.flatMap(([lo, up]) => (up < MAX_UPPER ? [lo, up] : [lo])))].sort((a, b) => a - b);
    for (const q of qtys.length ? qtys : [1]) {
      cases.push({ code: p.code, qty: q, expected: expectedNetUnit(p.listPrice, p.tiers?.method, bands, q) });
    }
  }
  return cases;
}

async function regressionCases(codes: string[], c: OrgContext, io: OrgIo): Promise<SimCase[]> {
  const out: SimCase[] = [];
  const now = nowIso();
  for (const code of codes) {
    const tiers = await io.query(
      "SELECT PriceAdjustmentSchedule.AdjustmentMethod, LowerBound, UpperBound, TierValue FROM PriceAdjustmentTier " +
        `WHERE Product2.ProductCode='${esc(code)}' AND (EffectiveTo=null OR EffectiveTo>${now})`
    );
    const lp = await io.query(
      `SELECT UnitPrice FROM PricebookEntry WHERE Product2.ProductCode='${esc(code)}' AND Pricebook2Id='${sid(c.pricebookId)}'` +
        (c.pricebookCcy ? ` AND CurrencyIsoCode='${sid(c.pricebookCcy)}'` : "")
    );
    if (!lp.length) throw new Blocked(`regression product ${code} has no price entry in the price book`);
    const bands = tiers
      .map((t) => [Number(t.LowerBound), Number(t.UpperBound), Number(t.TierValue)] as Band)
      .sort((a, b) => a[0] - b[0]);
    const method = tiers[0]?.PriceAdjustmentSchedule?.AdjustmentMethod as "Range" | "Slab" | undefined;
    const qty = bands.length ? bands[bands.length - 1][0] : 1;
    out.push({ code, qty, expected: expectedNetUnit(Number(lp[0].UnitPrice), method, bands, qty) });
  }
  return out;
}

export interface SimResult {
  code: string;
  qty: number;
  expected: number;
  simulated: number | null;
  ok: boolean;
}

const lineId = (n: number) => `0QL${String(n).padStart(12, "0")}GAA`;

/** Run the active pricing procedure on every band edge and compare with the numbers the spec implies. */
export async function simulate(spec: PricingSpec, c: OrgContext, io: OrgIo, regression: string[] = []): Promise<SimResult[]> {
  if (!c.context?.mappingId) throw new Blocked("no SalesTransaction context mapping found for the active procedure");
  const cases = [...simulationCases(spec), ...(await regressionCases(regression, c, io))];
  const codes = [...new Set(cases.map((x) => x.code))];
  const prods = await io.query(`SELECT Id, ProductCode FROM Product2 WHERE ProductCode IN ('${codes.map((x) => esc(x)).join("','")}')`);
  const idOf = new Map(prods.map((r) => [r.ProductCode as string, r.Id as string]));
  const missing = codes.filter((x) => !idOf.has(x));
  if (missing.length) throw new Blocked(`products not in the org yet (apply the plan first): ${missing.join(", ")}`);
  const body = {
    input: { variables: [] },
    config: { versionInfo: { configurationVersionId: c.versionId, effectiveDate: nowIso() } },
    contextInput: {
      name: c.context.name,
      contextMappingId: c.context.mappingId,
      value: {
        SalesTransaction: [
          {
            PriceBooks: c.pricebookId,
            CurrencyIsoCode: c.pricebookCcy,
            AppliedDiscount__std: null,
            AppliedDiscountAmount__std: null,
            TotalPriceOverride__std: null,
            AdjustmentDistributionLogic__std: null,
            SalesTransactionItem: cases.map((k, i) => ({
              LineItem: lineId(i + 1),
              Product: idOf.get(k.code),
              ProductSellingModel: c.psmId,
              LineItemQuantity: k.qty,
              ItemProductCode: k.code,
              ItemDiscountPercentage: null,
              ItemDiscountAmount: null,
            })),
          },
        ],
      },
    },
  };
  const out = await io.rest(
    `/connect/omnistudio/evaluation-services/version-definitions/${c.versionDefinitionId}/simulation?shouldSaveSimulationInput=false`,
    "PATCH",
    body
  );
  const items = out?.simulationResults?.[0]?.contextValue?.SalesTransaction?.[0]?.SalesTransactionItem as Rec[] | undefined;
  if (!items) throw new Blocked(`simulation returned no result: ${JSON.stringify(out).slice(0, 600)}`);
  const got = new Map(items.map((i) => [i.LineItem as string, i.NetUnitPrice as number | null | undefined]));
  return cases.map((k, i) => {
    const g = got.get(lineId(i + 1)) ?? null;
    return { code: k.code, qty: k.qty, expected: k.expected, simulated: g, ok: g !== null && Math.abs(Number(g) - k.expected) < 0.006 };
  });
}

export function renderSimulation(results: SimResult[], org: string): string {
  const ok = results.every((r) => r.ok);
  return [
    `# Pricing simulation on ${org}: ${ok ? "PASSED" : "FAILED"}`,
    "",
    "Evaluates the active pricing procedure server-side and saves nothing. It does not read the iPad's offline copy: sync the iPad and check Add Products there too.",
    "",
    "| Code | Qty | Expected net unit | Simulated | Result |",
    "|---|---|---|---|---|",
    ...results.map((r) => `| ${r.code} | ${r.qty} | ${r.expected} | ${r.simulated ?? "none"} | ${r.ok ? "OK" : "MISMATCH"} |`),
  ].join("\n");
}

// ---------------------------------------------------------------- verify

export interface VerifyRow {
  code: string;
  checks: { name: string; ok: boolean; value: string }[];
}

async function productChecks(p: Rec, c: OrgContext, io: OrgIo): Promise<VerifyRow["checks"]> {
  const checks: VerifyRow["checks"] = [];
  const add = (name: string, ok: boolean, value: string = String(ok)) => checks.push({ name, ok, value });
  const pid = p.Id as string;
  add("product active", !!p.IsActive);
  add(
    "selling model option",
    (await io.query(`SELECT Id FROM ProductSellingModelOption WHERE Product2Id='${sid(pid)}' AND ProductSellingModelId='${sid(c.psmId)}'`)).length > 0
  );
  add(
    "in catalog category",
    (await io.query(`SELECT Id FROM ProductCategoryProduct WHERE ProductId='${sid(pid)}' AND ProductCategory.CatalogId='${sid(c.catalogId)}'`)).length > 0
  );
  const pbes = await io.query(
    `SELECT Pricebook2Id, CurrencyIsoCode, IsActive, ProductSellingModelId FROM PricebookEntry WHERE Product2Id='${sid(pid)}'`
  );
  for (const ccy of Object.keys(c.currencies).sort()) {
    for (const [book, tag] of [[c.standardPbId, "standard"], [c.pricebookId, "custom"]] as const) {
      const e = pbes.find((x) => x.Pricebook2Id === book && x.CurrencyIsoCode === ccy);
      add(`${tag} entry ${ccy} active+PSM`, !!(e?.IsActive && e.ProductSellingModelId));
    }
  }
  for (const purpose of ["Quote", "Visit"]) {
    const pta = await io.query(
      `SELECT Id, Status FROM ProductTerritoryAvailability WHERE ProductId='${sid(pid)}' AND TerritoryId='${sid(c.territoryId)}' AND Purpose='${esc(purpose)}'`
    );
    add(`${purpose} PTA active`, pta[0]?.Status === "Active");
    if (!pta.length) continue;
    const det = await io.query(`SELECT Id FROM ProductTerrDtlAvailability WHERE ProdtTerritoryAvailabilityId='${sid(pta[0].Id)}'`);
    const acc = await io.query(
      `SELECT RecordId, HasReadAccess FROM UserRecordAccess WHERE UserId='${sid(c.repId)}' AND RecordId IN ${inList([pta[0].Id, ...det.map((d) => d.Id)])}`
    );
    add(`${purpose} PTA+detail readable by rep`, det.length > 0 && acc.every((a) => a.HasReadAccess));
  }
  if (c.assortmentId) {
    add("in store assortment", (await io.query(`SELECT Id FROM AssortmentProduct WHERE ProductId='${sid(pid)}' AND AssortmentId='${sid(c.assortmentId)}'`)).length > 0);
  }
  const tiers = await io.query(`SELECT PriceAdjustmentScheduleId, EffectiveFrom, EffectiveTo FROM PriceAdjustmentTier WHERE Product2Id='${sid(pid)}'`);
  const sids = new Set(Object.values(c.schedules).map((s) => s.Id));
  const onSched = tiers.filter((t) => sids.has(t.PriceAdjustmentScheduleId)).length;
  const noDates = tiers.filter((t) => !t.EffectiveFrom || !t.EffectiveTo).length;
  add("tiers on procedure schedules", true, String(onSched));
  add("tiers with empty dates (must be 0)", noDates === 0, String(noDates));
  return checks;
}

/** Check each product end to end: why it would not show on the iPad, or price at list. */
export async function verify(c: OrgContext, codes: string[], io: OrgIo): Promise<{ rows: VerifyRow[]; cache: string }> {
  const prods = await io.query(`SELECT Id, Name, ProductCode, IsActive FROM Product2 WHERE ProductCode IN ('${codes.map((x) => esc(x)).join("','")}')`);
  const rows: VerifyRow[] = [];
  for (const code of codes) {
    const p = prods.find((x) => x.ProductCode === code);
    rows.push({ code, checks: p ? await productChecks(p, c, io) : [{ name: "product exists", ok: false, value: "false" }] });
  }
  const cat = await io.query(
    "SELECT Status FROM LifeSciMobileMetadataRecord WHERE ParentMobileMetadataRecId=null ORDER BY Name DESC LIMIT 1"
  );
  return { rows, cache: cat[0]?.Status ?? "none" };
}

export function renderVerify(res: { rows: VerifyRow[]; cache: string }, org: string): string {
  const bad = res.rows.reduce((n, r) => n + r.checks.filter((k) => !k.ok).length, 0);
  const lines = [`# Pricing setup check on ${org}: ${bad ? `${bad} to fix` : "all checks pass"}`, ""];
  for (const r of res.rows) {
    lines.push(`## ${r.code}`, ...r.checks.map((k) => `- [${k.ok ? "OK" : "FIX"}] ${k.name}: ${k.value}`), "");
  }
  lines.push(`Newest mobile cache parent status: ${res.cache}.`);
  if (bad) {
    lines.push(
      "",
      "Data fixes (products, prices, tiers, alignments) need an iPad sync only. Regenerate the mobile metadata cache only for a metadata change: a pricing procedure change, new fields, or new objects on the cache list."
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- tools

export function orgIo(org: string): OrgIo {
  return {
    async query(soql) {
      const r = await runSoqlQuery(soql, org);
      if (!r.success) throw new Error(`SOQL failed: ${r.error ?? "unknown error"} -- ${soql.slice(0, 200)}`);
      return r.data?.records ?? [];
    },
    async rest(path, method = "GET", body) {
      const r = await apiRequest<Rec>(await dataPath(org, path), method, body, org);
      if (!r.success) throw new Error(`${method} ${path} failed: ${r.error ?? "unknown error"}`);
      return (r.data ?? {}) as Rec;
    },
  };
}

const bandSchema = z.tuple([z.number(), z.number(), z.number()]).describe("[lowerQty, upperQty, discountPercent]");
export const specSchema = z.object({
  catalog: z.string().describe("Product catalog name (must exist once)"),
  pricebook: z.string().describe("Custom price book name (active)"),
  territory: z.string().describe("Territory Name or DeveloperName the products are aligned to"),
  fieldRepUsername: z.string().describe("Username of the rep who must see the products on the iPad"),
  category: z.string().optional().describe("Product category in the catalog"),
  assortment: z.string().optional().describe("Store assortment name for Visit alignment"),
  updatePrices: z.boolean().optional(),
  replaceTiers: z.boolean().optional(),
  dates: z.object({ tierFrom: z.string().optional(), tierTo: z.string().optional() }).optional(),
  products: z
    .array(
      z.object({
        code: z.string(),
        name: z.string(),
        listPrice: z.number(),
        inAssortment: z.boolean().optional(),
        priority: z.boolean().optional(),
        tiers: z.object({ method: z.enum(["Range", "Slab"]), bands: z.array(bandSchema) }).optional(),
      })
    )
    .describe("Products to set up, with optional volume tiers"),
});

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

export async function resolveOrg(targetOrg?: string): Promise<{ org?: string; error?: string }> {
  const v = await validateOrgConnection();
  const org = targetOrg || v.targetOrg;
  return org ? { org } : { error: v.error ?? "No target org" };
}

async function withContext(
  spec: PricingSpec,
  targetOrg: string | undefined,
  run: (org: string, c: OrgContext, io: OrgIo) => Promise<string>
) {
  const { org, error } = await resolveOrg(targetOrg);
  if (!org) return text(`# Cannot run pricing setup check\n\n${error}`);
  const errs = validateSpec(spec as PricingSpec);
  if (errs.length) return text(`# Spec invalid\n\n${errs.map((e) => `- ${e}`).join("\n")}`);
  const io = orgIo(org);
  try {
    return text(await run(org, await discover(spec as PricingSpec, io), io));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return text(`# ${e instanceof Blocked ? "Blocked" : "Failed"}\n\n${msg}`);
  }
}

export function register(server: McpServer) {
  server.tool(
    "plan_om_pricing_setup",
    "Plan an Order Management pricing setup (release 264 features: products, list prices, price book entries in every active currency, category link, Quote and Visit product alignments, Range or Slab volume tiers) without changing the org. Compares the spec with the org and reports, per product, what would be reused, created, or refused as a conflict (different price, different tiers, inactive product, rep currency mismatch). Read-only. Data records only need an iPad sync afterwards, not a mobile metadata cache regeneration. Does not cover split quotes, account tier pricing, promotions or category volume discounts.",
    { spec: specSchema, targetOrg: z.string().optional().describe("Optional: org alias. Uses the current target org if omitted.") },
    async ({ spec, targetOrg }) =>
      withContext(spec as PricingSpec, targetOrg, async (org, c, io) =>
        renderPlan(spec as PricingSpec, c, await buildPlan(spec as PricingSpec, c, io), org)
      )
  );
  server.tool(
    "simulate_om_pricing",
    "Evaluate the active pricing procedure server-side for every volume tier band edge of the products in a spec (plus optional regression products) and compare each net unit price with the value the bands imply (Range uses the matching band; Slab is the weighted average). Saves nothing. Read-only. The products must already exist in the org. This does not read the iPad's offline copy.",
    {
      spec: specSchema,
      regressionCodes: z.array(z.string()).optional().describe("Existing tiered product codes to re-check at their top band"),
      targetOrg: z.string().optional().describe("Optional: org alias. Uses the current target org if omitted."),
    },
    async ({ spec, regressionCodes, targetOrg }) =>
      withContext(spec as PricingSpec, targetOrg, async (org, c, io) =>
        renderSimulation(await simulate(spec as PricingSpec, c, io, regressionCodes ?? []), org)
      )
  );
  server.tool(
    "verify_om_pricing_setup",
    "Check Order Management pricing setup for products end to end, to diagnose 'product not showing on the iPad' or 'priced at list price': product active, selling model option, catalog category, Standard and custom price book entries in every currency, Quote and Visit product alignments active and readable by the rep, assortment membership, tier counts on the procedure's schedules, tiers with empty dates, and the newest mobile cache status. Read-only.",
    {
      spec: specSchema,
      codes: z.array(z.string()).optional().describe("Product codes to check. Defaults to every product in the spec."),
      targetOrg: z.string().optional().describe("Optional: org alias. Uses the current target org if omitted."),
    },
    async ({ spec, codes, targetOrg }) =>
      withContext(spec as PricingSpec, targetOrg, async (org, c, io) =>
        renderVerify(await verify(c, codes?.length ? codes : (spec as PricingSpec).products.map((p) => p.code), io), org)
      )
  );
}
