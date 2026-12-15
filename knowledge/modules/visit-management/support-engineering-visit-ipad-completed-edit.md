# iPad shows Edit on a Completed visit and the tap does nothing

**What you see:** On iPad, Edit is visible on a Completed or Abandoned Interaction that was synced to the device. Tapping it does nothing. Interaction is the Visit label when Visit has been renamed.

Section Edit uses the `VisitPermissions` path. A Provider Visit that did not sync leaves status nil. `VisitPermissions` then treats the record as editable even though the Visit is Completed or Abandoned, so the button is shown. The tap does not edit the record.

## How to pin it

1. Confirm the Visit on the server is Completed or Abandoned, and that Edit is visible on the synced record on iPad.
2. Confirm `ProviderVisit` for that Visit is missing from the data on the device.
3. Section Edit reads status through `VisitPermissions`. With no synced Provider Visit, status is nil, so the Completed or Abandoned visit is treated as editable.
4. Stop. The button is shown because status is nil. It is not a stale cache of an earlier editable state.

## Required answer

The reply must include all of:

- Cause: section Edit follows `VisitPermissions`. A missing synced `ProviderVisit` leaves status nil, so a Completed or Abandoned visit is treated as editable.
- Evidence: the server status is Completed or Abandoned, `ProviderVisit` is absent on the device, and Edit is visible.
- Tapping Edit does nothing. The visit is not opened for edit.

## Do not

- Do not stop at an unreadable field, a stale cache, or a generic split between a visibility check and an edit-permission check.
- Do not leave the cause at "separate code paths" once the missing `ProviderVisit` and the nil status are confirmed.
