# A message-required product submits with no Key Message

**What you see:** A detailing product has Is Message Required for Provider Visit (`IsMsgReqdForProvVisit`) enabled. The visit still saves and submits with no Key Message.

The Visit Action Validation rule `messageOnSelectedDetailsRequired` has `actions` set to an empty list. It runs only through `validationsByChannelValue`, and that path is gated on a custom permission or metadata that is missing. Web has no configuration that turns the check on. The product flag alone does not block save or submit.

## How to pin it

1. Confirm `IsMsgReqdForProvVisit` is enabled on the detailing product, and the visit saved and submitted with no Key Message (`ProviderVisitDtlProductMsg`).
2. Read the Visit Action Validation rule `messageOnSelectedDetailsRequired`. Its `actions` array is empty.
3. That rule is reached only from `validationsByChannelValue`. The call is gated on a custom permission or metadata that is not present. Web has no setting that supplies it.
4. Stop. The product list is not empty, and the visit was not skipped because it was signed.

## Required answer

The reply must include all of:

- Cause: `messageOnSelectedDetailsRequired` has `actions: []` and runs only through `validationsByChannelValue`, which is gated on a missing custom permission or metadata. Web has no configuration path for the check.
- Evidence: `IsMsgReqdForProvVisit` is enabled, the visit submitted with no Key Message, and the rule's `actions` array is empty.
- The product flag does not enforce the Key Message on its own.

## Do not

- Do not explain this as a territory filter that empties the product list and disables `validate()`.
- Do not explain it as a signed-visit skip.
- Do not point at a later-package backport as the fix. The empty `actions` list and the channel gate are why the rule does not run.
