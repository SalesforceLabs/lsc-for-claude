# Custom Scripts

LSC4CE supports **JavaScript-based custom scripts** for workflow validation and visit action validation. Scripts run on the mobile device (and in web), are authored as headless LWCs, deployed via Workbench, and registered against the **Life Science Custom Script** object in Admin Console.

## Three Script Types

| Type | When it fires | Blocking? |
|---|---|---|
| **Validation** | On workflow status transition | ✅ Blocks via toast on error |
| **Workflow-Dependent Checklist** | When user clicks the info (ⓘ) icon | ❌ Informational only |
| **Visit Action Validation** | On Visit Sign / Submit | ✅ Blocks visit completion |

> A fourth type, Custom Permission–based, existed in OCE but is **not currently supported in LSC4CE**.

## Execution Context

Scripts have access to four variables:

- `record` (sync) — current entity record + context data
- `user` (sync) — current user fields
- `db` (async, **always `await`**) — query the database; results cached
- `env` (sync) — `actionName`, `fromStatus`, `toStatus`

Every accessor method has **namespace-prefixed** and **`noNs_`** variants — use the right one based on whether the field is package-shipped or customer-created.

## Documentation

## Support Engineering Training (LSC4CE Value Chain)

- [Validations using Custom Scripts](./support-engineering-validations-custom-scripts.md) — three script types, execution context, deployment workflow (LWC → Workbench → Admin Console → Refresh), troubleshooting (namespace mismatches, action label mismatches, missed Refresh, access issues)
- [Visit script passes every institution](../visit-management/support-engineering-visit-script-institution-guard.md) — the customer's Visit Action Validation script inverts the institution check. A missing Save dispatch is a second cause. The customer corrects the script.
- [Visit Save hangs on iPadOS 27](../visit-management/support-engineering-visit-submit-async-lws.md) — Safari and Chrome on iPadOS 27.0.1 leave Save and Submit spinning. An `async` promise in the custom validation script never settles under Lightning Web Security on WebKit 27. The same save works on iPadOS 26.6.1. Remove `async`.
- [Document ID rule skipped on iPad](../visit-management/support-engineering-visit-document-id-validation.md) — A Provider Visit validation rule on Document ID fires on web. iPad `saveOnly` skips it, and at Submit `ISCHANGED` and `ISNEW` are false. `REGEX` works.
- [Message required does not block submit](../visit-management/support-engineering-visit-message-required.md) — `messageOnSelectedDetailsRequired` has `actions: []` and runs only through `validationsByChannelValue`, gated on missing custom permission or metadata. `IsMsgReqdForProvVisit` alone does not require a Key Message. Web has no config path.
