# Order Management Pricing Setup Recipes - Winter '27 (264)

Task recipes for a pricing analyst who sets up sellable products, list prices and product-level volume discounts in a **sandbox or test org**, and needs the iPad to show them. Prerequisites (pricing recipe, procedure, context definition, Quote availability) are in [release-264-order-management-setup-runbook](./release-264-order-management-setup-runbook.md). Symptoms and fixes are in [release-264-order-management-store-check-troubleshooting](./release-264-order-management-store-check-troubleshooting.md).

**Scope.** Product-level setup only: categories, products, list prices, Range and Slab tiers on `PriceAdjustmentTier`. Nothing here covers features of later releases (split quotes into multiple deliveries, account tier or account group pricing, promotions, category or brand volume discounts).

## What "ready on the iPad" needs

| # | Record | Why the iPad needs it |
|---|---|---|
| 1 | `ProductCategory` in the catalog and `ProductCategoryProduct` | Category browse and Browse Catalogs |
| 2 | `Product2` (active, unit of measure, corporate currency) | The product |
| 3 | `ProductSellingModelOption` on the shared OneTime selling model | Pricing lookups key on the selling model |
| 4 | `PricebookEntry`, Standard first and then the custom price book, in every active currency, with `ProductSellingModelId` | List price. Add Products filters by the quote's price book and currency |
| 5 | `ProductTerritoryAvailability` with `Purpose = Quote` (plus the platform `ProductTerrDtlAvailability` row) | Add Products lists only territory-available products |
| 6 | Rep shares: the detail-row share always, the `ProductTerritoryAvailability` share only while its sharing is Private, and the catalog share | The rep must read the rows that sync to the device |
| 7 | Optional: `AssortmentProduct`, a `Purpose = Visit` availability row and its detail share | Store Check assortment and visit product list |
| 8 | `PriceAdjustmentTier` on the schedules the **active** procedure reads, with `EffectiveFrom` and `EffectiveTo` set | Volume discount. Undated tiers are skipped on the iPad |
| 9 | Decision-table refresh (the three pricing decision tables) | Pricing reads tiers and entries from the decision tables |
| 10 | Device sync, then a full app relaunch | Delivers items 1 to 8 to the iPad |

A new `ProductTerritoryAvailability` row is inserted with `Status = Queued` and moves to `Active` by itself. Poll it before moving on.

## Recipes

1. **Launch a category.** Create the category, products, list prices and tiers together.
2. **Add products to an existing category.** Same records, no new category, tiers optional.
3. **Add volume discounts to existing products.** Tiers only, on the schedule the active procedure reads.
4. **Change list prices.** Show old and new, update the `PricebookEntry` rows, refresh decision tables.
5. **Replace a tier ladder.** End-date the old tiers and add new ones. Not yet verified on a device.
6. **Diagnose "not on the iPad" or "priced at list".** Read-only checks of items 1 to 9, in the order above.
7. **Retire a setup.** End-date tiers, deactivate price entries and products. Nothing is deleted.

## Interpreting a request

| The analyst says | Tier band |
|---|---|
| "100+", "above 99" | 100 to 999999 |
| "up to 49", "1-49" | 1 to 49 |
| "50 to 99" | 50 to 99, both ends inclusive |
| "volume", "whole order at that rate" | `Range` |
| "slab", "graduated" | `Slab` |
| first band not given ("50+ 5%") | add 1 to 49 at 0% |

Rules: whole units; the first band starts at 1; bands are contiguous with no gap or overlap; the top band ends at 999999; 0 <= discount < 100; list price > 0; one schedule (Range or Slab) per product.

Worked at quantity 120, list $25, bands 1-49 0%, 50-99 5%, 100+ 10%:
- **Range:** all 120 units at 10% off, $22.50 per unit.
- **Slab:** 49 x 25 + 50 x 23.75 + 21 x 22.50 = 2884.00, $24.03 per unit.

## Order of work

1. **Read first.** Resolve the catalog, price books, currencies, selling model, territory, rep, and the active pricing procedure with the schedules it reads. Report anything missing as blocked, with the runbook step that builds it.
2. **Plan.** Show create, reuse or conflict for each record, before and after. Apply nothing until the analyst approves.
3. **Apply in dependency order:** category, product, selling model option, Standard price entry, custom price entry, availability and shares, tiers, decision-table refresh. Re-running must detect and reuse existing records.
4. **Simulate.** Price both ends of every band, and the top band at its lower bound, against the active procedure version. Compare with the expected net price before touching the device.
5. **Sync the iPad,** fully close and reopen the app, open a Draft quote, and check Add Products, then the net unit price at each band edge.

**Active schedule.** An insert into `PriceAdjustmentTier` can be rejected when its schedule is active (seen on API 68.0). The fallback is to deactivate the schedule, insert, and reactivate it. Pricing for that schedule is off for a few seconds, so ask first and use a quiet window on a shared org.

**Test orgs only.** Apply and retire steps must refuse a production org unless the user has confirmed it is a test org.

## Sync or regenerate the mobile cache

Item 10 above is a **sync**, not a cache regeneration. The rule these recipes follow:

- **Sync only:** new or changed rows in objects that are already in the mobile cache list: products, price book entries, product-level tiers, category links, territory availability and shares.
- **Regenerate** (new parent record, then sync, then relaunch): the metadata changes. That means a new pricing procedure version, new fields, layout or page changes, or a new object added to the cache list. See the object list in [release-264-quoted-orders-admin-setup](./release-264-quoted-orders-admin-setup.md).

Evidence for sync only: on a pricing setup run in a test org, two new products appeared in Add Products, a retired product disappeared, and net unit prices after Save matched the simulation at the band edges, all after a sync with no regeneration.

**Open question for review.** The setup runbook (item 8 of its quotable-product checklist) and the `lsc-order-management` skill say a new or cloned product needs a regenerated cache, while a territory-only change needs a sync. The run above did not need regeneration for new products. Reviewers who have seen a new product fail to appear after sync alone should say so here, with the org conditions, so the rule can be corrected in one place. This document does not change either existing statement.

## Out of scope

New schedules or procedure versions (a new schedule needs a new procedure version), cumulative or contract tiers, account-specific prices, and features of later releases.
