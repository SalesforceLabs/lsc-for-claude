# Product Detail Messages are missing when the Visit is created from the Account quick action

**What you see:** On web, Product Detail Messages do not appear on the Visit layout when the Visit is created from the quick action on the Account. A Visit of a record type whose layout includes that related list still shows them.

The quick action sets a Visit record type. That record type is assigned a page layout that has no Product Messages related list (`ProviderVisitDtlProductMsg`). The page draws the related lists on that layout, so the messages are absent. The message records and the product-message cache are not the gap.

## How to pin it

1. Create one Visit from the Account quick action and one Visit that shows Product Detail Messages. Read `RecordType.DeveloperName` on both.
2. Open the page layout assigned to the quick action's record type. The Product Messages related list is not on it. The layout for the Visit that shows the messages has that related list.
3. Stop. Do not compare HARs, and do not treat a parent or child product-message cache as the cause.

## Required answer

The reply must include all of:

- Cause: the Account quick action's Visit record type loads a page layout that does not include the Product Messages related list.
- Evidence: that record type, and the layout assignment that omits `ProviderVisitDtlProductMsg`.
- Fix: add the Product Messages related list to that layout, or assign the record type a page layout that already has it.

## Do not

- Do not explain this as a client-side parent or child product-message cache miss.
- Do not stop after suggesting a HAR comparison, a record-type check, or a quick-action setup check. Name the layout that the record type loads.
- Do not change product message records while that related list is missing from the layout.
