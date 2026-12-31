# Web Edit drops a saved marketing item for one user

**What you see:** On web, package 264.7, Edit on an existing Provider Visit does not mark an existing Provider Visit Marketing Item as selected for one user. Save then deletes that item. Other users still see it selected. iPad keeps it.

The affected user's locale is still a retired JDK format. Set that user's locale to English (Ireland), the ICU value. Save deletes the item because Edit did not mark it selected. The delete is that side effect.

This is the user's locale. An org locale of `en_IE_EURO` that blocks Samples and Direct to Practitioner after a product is selected is [support-engineering-visit-sample-dtp-locale.md](./support-engineering-visit-sample-dtp-locale.md). A web Edit that shows no marketing-item section at all, with territory and field-level security already confirmed, is [support-engineering-visit-marketing-items-web-edit.md](./support-engineering-visit-marketing-items-web-edit.md).

## How to pin it

1. Open the same Provider Visit in Edit as the affected user and as a user who still sees the marketing item selected. The item record is the same. The locale is not.
2. Read the affected user's locale. It is a JDK value from before the ICU locale formats.
3. Set that user's locale to English (Ireland). Edit marks the existing Provider Visit Marketing Item selected, and Save keeps it.
4. Stop. Territory and a user-level metadata override are not the difference between these two users.

## Required answer

The reply must include all of:

- Cause: the affected user's locale is a retired JDK format. Web Edit on package 264.7 does not mark the existing Provider Visit Marketing Item selected.
- Evidence: one user loses the selection in Edit, another user on the same visit does not, and the user's locale is the retired JDK value.
- Fix: set the user's locale to English (Ireland). The delete on Save is the unmarked item being removed. It is not a separate delete rule.

## Do not

- Do not treat the delete as its own defect.
- Do not explain one affected user as two orgs mixed in one report.
- Do not lead with a user-level `LifeSciMetadataRecord`, territory, or time zone. The locale is the cause.
