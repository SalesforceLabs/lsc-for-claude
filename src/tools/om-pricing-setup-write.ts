import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  Blocked,
  buildPlan,
  discover,
  orgIo,
  priceIn,
  resolveOrg,
  specSchema,
  validateSpec,
  type OrgContext,
  type OrgIo,
  type PricingSpec,
} from "./om-pricing-setup.js";

/**
 * Order Management pricing setup, write half: apply a spec and retire products.
 *
 * Release 264 features only (see om-pricing-setup.ts). Rules:
 * - Re-plans against the org at call time and refuses on any conflict (stale-plan check).
 * - Takes a backup of the rows it may touch before the first write.
 * - Never deletes. Retire end-dates tiers and deactivates price entries and products.
 * - Toggling a volume schedule (deactivate, write, reactivate) needs allowScheduleToggle.
 * - Does not regenerate the mobile metadata cache: data records only need an iPad sync.
 */

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DECISION_TABLES = [
  "Price_Book_Entry_Decision_Table_v2",
  "Price_Adjustment_Tier_Decision_Table",
  "Tiered_Adjustment_Tier_Decision_Table",
];

export interface WriteDeps {
  sleep: (ms: number) => Promise<void>;
  /** Persist a backup and say where it is. */
  saveBackup: (name: string, data: unknown) => Promise<string>;
  pollEveryMs: number;
  pollLimitMs: number;
}

export const defaultDeps = (): WriteDeps => ({
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  saveBackup: async (name, data) => {
    const dir = await mkdtemp(join(tmpdir(), "lsc-om-pricing-"));
    const file = join(dir, name);
    await writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
    return file;
  },
  pollEveryMs: 10_000,
  pollLimitMs: 180_000,
});

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const inList = (ids: string[]) => (ids.length ? `(${ids.map((i) => `'${esc(i)}'`).join(",")})` : "('')");
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------- org writes

async function composite(io: OrgIo, method: "POST" | "PATCH", sobject: string, rows: Rec[]): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < rows.length; i += 200) {
    const records = rows.slice(i, i + 200).map((r) => ({ attributes: { type: sobject }, ...r }));
    const out = (await io.rest("/composite/sobjects", method, { allOrNone: true, records })) as unknown as Rec[];
    const bad = (Array.isArray(out) ? out : []).filter((o) => !o.success);
    if (bad.length) throw new Error(`${method === "POST" ? "Insert" : "Update"} ${sobject} failed: ${JSON.stringify(bad).slice(0, 1500)}`);
    ids.push(...(Array.isArray(out) ? out : []).map((o) => o.id as string));
  }
  return ids;
}
const insertRows = (io: OrgIo, sobject: string, rows: Rec[]) => (rows.length ? composite(io, "POST", sobject, rows) : Promise.resolve([]));
const updateRows = (io: OrgIo, sobject: string, rows: Rec[]) => (rows.length ? composite(io, "PATCH", sobject, rows) : Promise.resolve([]));

async function poll<T>(deps: WriteDeps, label: string, fn: () => Promise<{ ok: boolean; info: T }>): Promise<T> {
  let waited = 0;
  for (;;) {
    const r = await fn();
    if (r.ok) return r.info;
    if (waited >= deps.pollLimitMs) throw new Blocked(`${label} did not complete in ${Math.round(deps.pollLimitMs / 1000)}s: ${JSON.stringify(r.info)}`);
    await deps.sleep(deps.pollEveryMs);
    waited += deps.pollEveryMs;
  }
}

async function ensureShares(io: OrgIo, c: OrgContext, shareObj: string, parentIds: string[], log: string[]): Promise<void> {
  if (!parentIds.length) return;
  const have = new Set(
    (await io.query(`SELECT ParentId FROM ${shareObj} WHERE UserOrGroupId='${c.repId}' AND ParentId IN ${inList(parentIds)}`)).map((r) => r.ParentId)
  );
  const rows = parentIds
    .filter((p) => !have.has(p))
    .map((p) => ({ ParentId: p, UserOrGroupId: c.repId, AccessLevel: "Read", RowCause: "Manual" }));
  await insertRows(io, shareObj, rows);
  log.push(`${shareObj}: created ${rows.length}, reused ${have.size}`);
}

async function ensurePta(io: OrgIo, c: OrgContext, pids: string[], purpose: "Quote" | "Visit", deps: WriteDeps, log: string[]): Promise<void> {
  const sel = (cols: string) =>
    `SELECT ${cols} FROM ProductTerritoryAvailability WHERE TerritoryId='${c.territoryId}' AND Purpose='${purpose}' AND ProductId IN ${inList(pids)}`;
  const have = new Set((await io.query(sel("Id, ProductId, Status"))).map((r) => r.ProductId));
  let created = 0;
  for (const pid of pids) {
    if (have.has(pid)) continue;
    const body: Rec = {
      ProductId: pid,
      TerritoryId: c.territoryId,
      AlignmentType: "Territory Inclusion",
      Purpose: purpose,
      UsageType: "LifeSciences",
      Status: "Queued",
    };
    if (c.multiCurrency) body.CurrencyIsoCode = c.pricebookCcy ?? c.corporateCcy;
    await io.rest("/sobjects/ProductTerritoryAvailability", "POST", body);
    created++;
  }
  log.push(`Product alignment ${purpose}: created ${created}, reused ${have.size}`);
  const info = await poll(deps, `${purpose} product alignment activation`, async () => {
    const rows = await io.query(sel("Id, Status"));
    const ids = rows.map((r) => r.Id as string);
    const det = await io.query(
      `SELECT Id, ProdtTerritoryAvailabilityId FROM ProductTerrDtlAvailability WHERE ProdtTerritoryAvailabilityId IN ${inList(ids)}`
    );
    const active = rows.length === pids.length && rows.every((r) => r.Status === "Active");
    const covered = ids.every((id) => det.some((d) => d.ProdtTerritoryAvailabilityId === id));
    return { ok: active && covered, info: { pta: ids, ptda: det.map((d) => d.Id as string), status: rows.map((r) => r.Status) } };
  });
  await ensureShares(io, c, "ProductTerrDtlAvailabilityShare", info.ptda, log);
  if (c.sharing.ProductTerritoryAvailability === "Private") await ensureShares(io, c, "ProductTerritoryAvailabilityShare", info.pta, log);
}

async function toggleSchedules(io: OrgIo, ids: string[], active: boolean): Promise<void> {
  for (const id of ids) await io.rest(`/sobjects/PriceAdjustmentSchedule/${id}`, "PATCH", { IsActive: active });
}

/** Write rows to the tier table; on rejection by an active schedule, toggle it only with consent. */
async function writeTiers(
  io: OrgIo,
  op: "POST" | "PATCH",
  rows: Rec[],
  scheds: { Id: string; Name: string; IsActive: boolean }[],
  allowToggle: boolean,
  log: string[]
): Promise<string[]> {
  try {
    return await composite(io, op, "PriceAdjustmentTier", rows);
  } catch (e) {
    const active = scheds.filter((s) => s.IsActive);
    const names = scheds.map((s) => s.Name).join(", ");
    if (!active.length || !allowToggle) {
      throw new Blocked(
        `Tier ${op === "POST" ? "insert" : "update"} on ${names} was rejected: ${e instanceof Error ? e.message.slice(0, 400) : e}\n` +
          "Ask the user to approve a brief deactivate, write, reactivate of the schedule, then re-run with allowScheduleToggle=true."
      );
    }
    log.push(`Tier write on active ${names} rejected; toggling the schedule (consented)`);
    await toggleSchedules(io, active.map((s) => s.Id), false);
    try {
      return await composite(io, op, "PriceAdjustmentTier", rows);
    } finally {
      await toggleSchedules(io, active.map((s) => s.Id), true);
    }
  }
}

async function refreshDecisionTables(io: OrgIo, deps: WriteDeps, log: string[]): Promise<void> {
  const post = nowIso();
  await deps.sleep(Math.min(1000, deps.pollEveryMs));
  await io.rest("/actions/standard/refreshDecisionTable", "POST", { inputs: DECISION_TABLES.map((n) => ({ DecisionTableApiName: n })) });
  await poll(deps, "decision-table refresh", async () => {
    const rows = await io.query(
      `SELECT DeveloperName, RefreshStatus, LastModifiedDate FROM DecisionTable WHERE DeveloperName IN ${inList(DECISION_TABLES)}`
    );
    const ok = rows.length === DECISION_TABLES.length && rows.every((r) => r.RefreshStatus === "Completed" && String(r.LastModifiedDate).slice(0, 19) >= post.slice(0, 19));
    return { ok, info: rows.map((r) => [r.DeveloperName, r.RefreshStatus]) };
  });
  log.push("Decision tables refreshed (Completed)");
}

/** Refuse to write to a non-sandbox org unless the caller says it is a test org. */
export function guardOrg(isSandbox: boolean, orgKind?: string): void {
  if (!isSandbox && orgKind !== "test") {
    throw new Blocked("This org is not a sandbox. Pricing setup writes only to sandboxes, or to a non-sandbox org the user confirms is a test org (orgKind=test).");
  }
}

// ---------------------------------------------------------------- apply

async function takeBackup(io: OrgIo, c: OrgContext, pids: string[], deps: WriteDeps): Promise<string> {
  const sids = Object.values(c.schedules).map((s) => s.Id as string);
  const b: Rec = { takenAt: nowIso() };
  b.products = await io.query(`SELECT Id, Name, ProductCode, IsActive FROM Product2 WHERE Id IN ${inList(pids)}`);
  b.pbes = await io.query(`SELECT Id, Pricebook2Id, Product2Id, CurrencyIsoCode, UnitPrice, IsActive FROM PricebookEntry WHERE Product2Id IN ${inList(pids)}`);
  b.schedules = await io.query(`SELECT Id, Name, IsActive, EffectiveFrom, EffectiveTo FROM PriceAdjustmentSchedule WHERE Id IN ${inList(sids)}`);
  b.tiers = await io.query(
    `SELECT Id, PriceAdjustmentScheduleId, Product2Id, LowerBound, UpperBound, TierValue, EffectiveFrom, EffectiveTo FROM PriceAdjustmentTier WHERE PriceAdjustmentScheduleId IN ${inList(sids)}`
  );
  b.ptas = await io.query(`SELECT Id, ProductId, Purpose, Status FROM ProductTerritoryAvailability WHERE TerritoryId='${c.territoryId}'`);
  if (c.assortmentId) {
    b.assortmentProducts = await io.query(`SELECT Id, ProductId, IsRequired FROM AssortmentProduct WHERE AssortmentId='${c.assortmentId}'`);
  }
  return deps.saveBackup(`backup-${nowIso().replace(/[:.]/g, "-")}.json`, b);
}

async function applyPbes(io: OrgIo, spec: PricingSpec, c: OrgContext, pid: Record<string, string>, log: string[]): Promise<void> {
  const pids = Object.values(pid);
  const pbes = await io.query(`SELECT Id, Pricebook2Id, Product2Id, CurrencyIsoCode, UnitPrice, IsActive FROM PricebookEntry WHERE Product2Id IN ${inList(pids)}`);
  for (const [book, tag] of [[c.standardPbId, "standard"], [c.pricebookId, "custom"]] as const) {
    const ins: Rec[] = [];
    const upd: Rec[] = [];
    for (const p of spec.products) {
      for (const ccy of Object.keys(c.currencies).sort()) {
        const want = priceIn(ccy, p.listPrice, c);
        const e = pbes.find((r) => r.Pricebook2Id === book && r.Product2Id === pid[p.code] && r.CurrencyIsoCode === ccy);
        if (!e) {
          ins.push({ Pricebook2Id: book, Product2Id: pid[p.code], ProductSellingModelId: c.psmId, UnitPrice: want, CurrencyIsoCode: ccy, IsActive: true });
        } else if (Math.abs(Number(e.UnitPrice) - want) > 0.004 && spec.updatePrices) {
          upd.push({ Id: e.Id, UnitPrice: want, IsActive: true });
        } else if (!e.IsActive) {
          upd.push({ Id: e.Id, IsActive: true });
        }
      }
    }
    await insertRows(io, "PricebookEntry", ins);
    await updateRows(io, "PricebookEntry", upd);
    log.push(`Price entries (${tag}): created ${ins.length}, updated ${upd.length}`);
  }
}

async function applyTiers(io: OrgIo, spec: PricingSpec, c: OrgContext, pid: Record<string, string>, allowToggle: boolean, log: string[]): Promise<void> {
  const pids = Object.values(pid);
  const dfrom = spec.dates?.tierFrom || `${new Date().getUTCFullYear()}-01-01T00:00:00.000Z`;
  const dto = spec.dates?.tierTo || "2099-12-31T00:00:00.000Z";
  const cur = await io.query(
    `SELECT Id, PriceAdjustmentScheduleId, Product2Id, LowerBound, UpperBound, TierValue, EffectiveTo FROM PriceAdjustmentTier WHERE Product2Id IN ${inList(pids)}`
  );
  for (const method of ["Range", "Slab"] as const) {
    const sched = c.schedules[method];
    const rows: Rec[] = [];
    const endDate: Rec[] = [];
    for (const p of spec.products) {
      const t = p.tiers;
      if (!t || t.method !== method) continue;
      const now = nowIso();
      const mine = cur.filter((r) => r.Product2Id === pid[p.code] && r.PriceAdjustmentScheduleId === sched.Id && (r.EffectiveTo == null || r.EffectiveTo > now));
      const key = (a: number[]) => a.join("|");
      const want = t.bands.map((b) => b.map(Number)).sort((a, b) => a[0] - b[0]);
      const have = mine.map((r) => [Number(r.LowerBound), Number(r.UpperBound), Number(r.TierValue)]).sort((a, b) => a[0] - b[0]);
      if (mine.length && want.map(key).join(";") === have.map(key).join(";")) continue;
      let start = dfrom;
      if (mine.length) {
        start = now;
        endDate.push(...mine.map((r) => ({ Id: r.Id, EffectiveTo: now })));
      }
      for (const [lo, up, pct] of t.bands) {
        rows.push({
          PriceAdjustmentScheduleId: sched.Id,
          Product2Id: pid[p.code],
          ProductSellingModelId: c.psmId,
          LowerBound: lo,
          UpperBound: up,
          TierType: "AdjustmentPercentage",
          TierValue: pct,
          EffectiveFrom: start,
          EffectiveTo: dto,
        });
      }
    }
    if (endDate.length) {
      await writeTiers(io, "PATCH", endDate, [sched as { Id: string; Name: string; IsActive: boolean }], allowToggle, log);
      log.push(`${sched.Name}: end-dated ${endDate.length} old tiers`);
    }
    if (rows.length) {
      await writeTiers(io, "POST", rows, [sched as { Id: string; Name: string; IsActive: boolean }], allowToggle, log);
      log.push(`${sched.Name}: inserted ${rows.length} tiers`);
    }
  }
}

async function dateGate(io: OrgIo, c: OrgContext, pids: string[]): Promise<void> {
  const bad = await io.query(`SELECT Id FROM PriceAdjustmentTier WHERE Product2Id IN ${inList(pids)} AND (EffectiveFrom=null OR EffectiveTo=null)`);
  if (bad.length) throw new Blocked(`${bad.length} tiers have empty effective dates; the iPad skips them`);
  const sch = await io.query(`SELECT Name, IsActive FROM PriceAdjustmentSchedule WHERE Id IN ${inList(Object.values(c.schedules).map((s) => s.Id))}`);
  if (!sch.every((s) => s.IsActive)) throw new Blocked(`a target schedule is inactive after apply: ${sch.filter((s) => !s.IsActive).map((s) => s.Name).join(", ")}`);
}

/** Make the org match the spec. Returns a plain-text report. Throws Blocked when it must not proceed. */
export async function applySetup(
  spec: PricingSpec,
  c: OrgContext,
  io: OrgIo,
  opts: { orgKind?: string; allowScheduleToggle?: boolean },
  deps: WriteDeps = defaultDeps()
): Promise<string> {
  guardOrg(c.isSandbox, opts.orgKind);
  const plan = await buildPlan(spec, c, io);
  if (plan.conflicts.length) {
    throw new Blocked(`The plan has conflicts, so nothing was changed. Resolve them and re-plan:\n${plan.conflicts.map((x) => `- ${x}`).join("\n")}`);
  }
  const log: string[] = [];
  const codes = spec.products.map((p) => p.code);
  const existing: Record<string, string> = {};
  for (const r of await io.query(`SELECT Id, ProductCode FROM Product2 WHERE ProductCode IN ${inList(codes)}`)) existing[r.ProductCode] = r.Id;
  const backupFile = await takeBackup(io, c, Object.values(existing), deps);
  log.push(`Backup saved to ${backupFile}`);

  let catId: string | undefined;
  if (spec.category) {
    const cats = await io.query(`SELECT Id FROM ProductCategory WHERE Name='${esc(spec.category)}' AND CatalogId='${c.catalogId}'`);
    catId = cats[0]?.Id;
    if (!catId) {
      catId = (await insertRows(io, "ProductCategory", [{ Name: spec.category, CatalogId: c.catalogId }]))[0];
      log.push("Category created");
    }
  }
  const fresh = spec.products.filter((p) => !existing[p.code]).map((p) => {
    const row: Rec = { Name: p.name, ProductCode: p.code, IsActive: true };
    if (c.multiCurrency) row.CurrencyIsoCode = c.corporateCcy;
    return row;
  });
  const newIds = await insertRows(io, "Product2", fresh);
  fresh.forEach((r, i) => (existing[r.ProductCode] = newIds[i]));
  log.push(`Products: created ${newIds.length}, reused ${codes.length - newIds.length}`);
  const pid = Object.fromEntries(codes.map((k) => [k, existing[k]]));
  const pids = Object.values(pid);

  const haveSm = new Set(
    (await io.query(`SELECT Product2Id FROM ProductSellingModelOption WHERE ProductSellingModelId='${c.psmId}' AND Product2Id IN ${inList(pids)}`)).map((r) => r.Product2Id)
  );
  const smRows = pids.filter((i) => !haveSm.has(i)).map((i) => ({ Product2Id: i, ProductSellingModelId: c.psmId }));
  await insertRows(io, "ProductSellingModelOption", smRows);
  log.push(`Selling model options: created ${smRows.length}`);

  if (catId) {
    const haveCat = new Set((await io.query(`SELECT ProductId FROM ProductCategoryProduct WHERE ProductCategoryId='${catId}'`)).map((r) => r.ProductId));
    const rows = pids.filter((i) => !haveCat.has(i)).map((i) => ({ ProductId: i, ProductCategoryId: catId }));
    await insertRows(io, "ProductCategoryProduct", rows);
    log.push(`Category membership: created ${rows.length}`);
  }
  await applyPbes(io, spec, c, pid, log);
  if (c.sharing.ProductCatalog === "Private") await ensureShares(io, c, "ProductCatalogShare", [c.catalogId], log);
  await ensurePta(io, c, pids, "Quote", deps, log);
  if (c.assortmentId) {
    const apids = spec.products.filter((p) => p.inAssortment !== false).map((p) => pid[p.code]);
    const haveA = new Set((await io.query(`SELECT ProductId FROM AssortmentProduct WHERE AssortmentId='${c.assortmentId}'`)).map((r) => r.ProductId));
    const prio = new Set(spec.products.filter((p) => p.priority).map((p) => pid[p.code]));
    const rows = apids.filter((i) => !haveA.has(i)).map((i) => ({ AssortmentId: c.assortmentId, ProductId: i, IsRequired: prio.has(i) }));
    await insertRows(io, "AssortmentProduct", rows);
    log.push(`Assortment products: created ${rows.length}`);
    if (apids.length) await ensurePta(io, c, apids, "Visit", deps, log);
  }
  await applyTiers(io, spec, c, pid, !!opts.allowScheduleToggle, log);
  await dateGate(io, c, pids);
  log.push("Date gate passed; schedules active");
  await refreshDecisionTables(io, deps, log);
  return [
    "# Pricing setup applied",
    "",
    ...log.map((l) => `- ${l}`),
    "",
    "Nothing was deleted and the mobile metadata cache was not regenerated. Next: run simulate_om_pricing, sync the iPad and fully relaunch the app.",
  ].join("\n");
}

// ---------------------------------------------------------------- retire

/** End-date tiers and deactivate price entries and products for the given codes. Never deletes. */
export async function retireSetup(
  codes: string[],
  isSandbox: boolean,
  io: OrgIo,
  opts: { orgKind?: string; allowScheduleToggle?: boolean },
  deps: WriteDeps = defaultDeps()
): Promise<string> {
  guardOrg(isSandbox, opts.orgKind);
  if (!codes.length) throw new Blocked("codes is empty");
  const prods = await io.query(`SELECT Id, ProductCode, IsActive FROM Product2 WHERE ProductCode IN ${inList(codes)}`);
  const missing = codes.filter((k) => !prods.some((r) => r.ProductCode === k));
  if (missing.length) throw new Blocked(`product codes not found in the org: ${missing.join(", ")}`);
  const pids = prods.map((r) => r.Id as string);
  const cut = nowIso();
  const tiers = await io.query(`SELECT Id, PriceAdjustmentScheduleId FROM PriceAdjustmentTier WHERE Product2Id IN ${inList(pids)} AND (EffectiveTo=null OR EffectiveTo>${cut})`);
  const pbes = await io.query(`SELECT Id FROM PricebookEntry WHERE Product2Id IN ${inList(pids)} AND IsActive=true`);
  const log: string[] = [];
  const backup = await deps.saveBackup(`retire-${cut.replace(/[:.]/g, "-")}.json`, { codes, products: prods, tiers, pbes });
  log.push(`Backup saved to ${backup}`);
  if (tiers.length) {
    const sids = [...new Set(tiers.map((t) => t.PriceAdjustmentScheduleId as string))];
    const scheds = (await io.query(`SELECT Id, Name, IsActive FROM PriceAdjustmentSchedule WHERE Id IN ${inList(sids)}`)) as { Id: string; Name: string; IsActive: boolean }[];
    await writeTiers(io, "PATCH", tiers.map((t) => ({ Id: t.Id, EffectiveTo: cut })), scheds, !!opts.allowScheduleToggle, log);
    log.push(`Tiers end-dated: ${tiers.length}`);
  }
  await updateRows(io, "PricebookEntry", pbes.map((r) => ({ Id: r.Id, IsActive: false })));
  log.push(`Price entries deactivated: ${pbes.length}`);
  await updateRows(io, "Product2", pids.map((i) => ({ Id: i, IsActive: false })));
  log.push(`Products deactivated: ${pids.length}`);
  await refreshDecisionTables(io, deps, log);
  return [
    "# Pricing setup retired",
    "",
    ...log.map((l) => `- ${l}`),
    "",
    "Nothing was deleted. Product alignments and assortment rows were left in place. Next: sync the iPad.",
  ].join("\n");
}

// ---------------------------------------------------------------- tools

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const orgKindSchema = z.literal("test").optional().describe('Required only when the org is not a sandbox: "test" confirms the user said it is a test org.');
const toggleSchema = z
  .boolean()
  .optional()
  .describe("Only after the user approves: allow a brief deactivate, write, reactivate of the Volume schedule when the org rejects tier writes on an active schedule.");

export function register(server: McpServer) {
  server.tool(
    "apply_om_pricing_setup",
    "Apply an Order Management pricing setup to the org (release 264 features: products, price book entries in every active currency, category link, Quote and Visit product alignments with rep shares, Range or Slab volume tiers, decision-table refresh). Re-plans at call time and refuses on any conflict, so run plan_om_pricing_setup first and show the user the plan. Takes a backup first, never deletes, and does not regenerate the mobile metadata cache (data records only need an iPad sync). Writes only to sandboxes unless orgKind is test. Afterwards run simulate_om_pricing. Does not cover split quotes, account tier pricing, promotions or category volume discounts.",
    { spec: specSchema, orgKind: orgKindSchema, allowScheduleToggle: toggleSchema, targetOrg: z.string().optional().describe("Optional: org alias. Uses the current target org if omitted.") },
    async ({ spec, orgKind, allowScheduleToggle, targetOrg }) => {
      const { org, error } = await resolveOrg(targetOrg);
      if (!org) return text(`# Cannot apply pricing setup\n\n${error}`);
      const errs = validateSpec(spec as PricingSpec);
      if (errs.length) return text(`# Spec invalid\n\n${errs.map((e) => `- ${e}`).join("\n")}`);
      const io = orgIo(org);
      try {
        const c = await discover(spec as PricingSpec, io);
        return text(await applySetup(spec as PricingSpec, c, io, { orgKind, allowScheduleToggle }));
      } catch (e) {
        return text(`# ${e instanceof Blocked ? "Blocked" : "Failed"}\n\n${e instanceof Error ? e.message : String(e)}`);
      }
    }
  );
  server.tool(
    "retire_om_pricing_setup",
    "Retire Order Management pricing setup for product codes: end-date their open volume tiers, deactivate their price book entries and the products, then refresh the decision tables. Never deletes; product alignments and assortment rows stay. Takes a backup first. Writes only to sandboxes unless orgKind is test.",
    {
      codes: z.array(z.string()).describe("Product codes to retire"),
      orgKind: orgKindSchema,
      allowScheduleToggle: toggleSchema,
      targetOrg: z.string().optional().describe("Optional: org alias. Uses the current target org if omitted."),
    },
    async ({ codes, orgKind, allowScheduleToggle, targetOrg }) => {
      const { org, error } = await resolveOrg(targetOrg);
      if (!org) return text(`# Cannot retire pricing setup\n\n${error}`);
      const io = orgIo(org);
      try {
        const isSandbox = !!(await io.query("SELECT IsSandbox FROM Organization"))[0]?.IsSandbox;
        return text(await retireSetup(codes, isSandbox, io, { orgKind, allowScheduleToggle }));
      } catch (e) {
        return text(`# ${e instanceof Blocked ? "Blocked" : "Failed"}\n\n${e instanceof Error ? e.message : String(e)}`);
      }
    }
  );
}
