# Product Management

## Documentation Files

- [Product Management Configuration Guide](./product-management-configuration-guide.md)
- [Product Management Demo Transcript](./product-management-demo-transcript.md)
- [support-engineering-presentation-guidance-dates](./support-engineering-presentation-guidance-dates.md) — `PresentationItemService.isActiveProductGuidance` and its DAO filter `IsActive` only and omit `EffectiveStartDate` / `EffectiveEndDate`. The direct product path applies the dates.
- [support-engineering-visit-unaligned-therapeutic-area](../visit-management/support-engineering-visit-unaligned-therapeutic-area.md) — A Brand whose parent Therapeutic Area is off the territory is a supported setup. Web and the mobile app disagree on selecting that Brand during Visit creation, and neither result is the expected one.
- [support-engineering-visit-quick-action-product-messages](../visit-management/support-engineering-visit-quick-action-product-messages.md) — Product Detail Messages are missing on web when the Visit is created from the Account quick action because that record type's layout has no Product Messages related list. Not a cache miss.
- [support-engineering-visit-sidebar-brand](../visit-management/support-engineering-visit-sidebar-brand.md) — Ticking a product in the iPad sidebar during Visit creation writes only `ProductId`. `BrandId` is set only from the Add Product modal.
