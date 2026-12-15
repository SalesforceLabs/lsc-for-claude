# iPad sidebar product selection does not set Brand

**What you see:** During Visit creation on iPad, Brand stays empty after a product is ticked in the sidebar.

Ticking a product in the sidebar writes only `ProductId`. `BrandId` is set only when the product is added from the Add Product modal. Use the modal.

## How to pin it

1. Create a visit on iPad and tick a product in the sidebar. Read the detailing row. `ProductId` is set. `BrandId` is blank.
2. Add the same product from the Add Product modal. `BrandId` is set.
3. Stop. The sidebar write and the modal write are different. Only the modal sets Brand.

## Required answer

The reply must include all of:

- Cause: ticking a product in the iPad sidebar writes only `ProductId`. The Add Product modal is the path that sets `BrandId`.
- Evidence: a sidebar selection with `ProductId` set and `BrandId` blank, and the same product from the modal with `BrandId` set.
- Workaround: add the product from the Add Product modal.

## Do not

- Do not say a server hook failed to write `BrandId`. The sidebar payload does not include it.
- Do not stop after an unverified guess that the create payload omits Brand. Compare the sidebar tick with the Add Product modal.
- Do not leave the iPad write path open once those two saves are compared.
