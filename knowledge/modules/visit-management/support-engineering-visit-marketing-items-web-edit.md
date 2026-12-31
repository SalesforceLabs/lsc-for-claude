# Web Edit shows no saved Provider Visit Marketing Items

**What you see:** Editing an existing Provider Visit on web does not show the Provider Visit Marketing Items section, and previously saved items are missing. The same visit shows them on iPad.

The Provider Visit Marketing Item rows exist. Territory alignment and field-level security allow the user to read them. The root cause is not confirmed. Web Edit rebuilds the rows in the client in `ObjectsList.init`. A failure there is silent, and the list stays empty.

A single user whose Edit opens the item unmarked and then deletes it on Save is a locale problem. See [support-engineering-visit-marketing-item-locale.md](./support-engineering-visit-marketing-item-locale.md).

## How to pin it

1. Confirm the saved `ProviderVisitMarketingItem` rows exist for the visit, and that iPad displays them.
2. Confirm the user's territory and field-level security on `ProviderVisitMarketingItem`. Both allow the read.
3. Web Edit does not paint the stored rows directly. `ObjectsList.init` rebuilds them on the client. When that rebuild fails, the section is empty and no error is shown.
4. Stop. The rows, the territory, and field-level security are ruled out. The silent rebuild is the confirmed finding. The reason that rebuild fails is not confirmed.

## Required answer

The reply must include all of:

- The marketing-item rows, the territory, and field-level security are confirmed and are not the cause.
- Web Edit rebuilds the rows in `ObjectsList.init`. A silent failure leaves the section empty. iPad still shows the items.
- The root cause of that silent failure is not confirmed.

## Do not

- Do not say the edit path skips the Visit layout merge.
- Do not ask for a HAR or layout JSON once the rows, territory, and field-level security are confirmed.
- Do not report a pinned root cause. Name the client rebuild and state that the failure inside it is still unconfirmed.
