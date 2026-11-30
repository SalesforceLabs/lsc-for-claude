# A shared Visit is on the Activity Timeline and missing from Calendar

**What you see:** Another rep can open a Visit, or see it on the Activity Timeline, because `VisitChangedEventShareHandler` shared it. The same Visit does not appear on that rep's main Calendar.

`VisitChangedEventShareHandler` manages Visit record-level sharing from Account and Territory sharing. That share is what makes the Visit visible on the Activity Timeline. Record-level sharing does not place the Visit on Calendar, and the handler does not override Calendar's visibility filtering.

Calendar also filters on the Visit's Territory.

- **Same territory.** A shared Visit may appear when its Territory matches the territory the user currently has selected, and the other Calendar filters are met.
- **Different territories.** A shared Visit does not appear on the main Calendar from record-level sharing alone. A Visit from another territory appears through a supported path: the user is a Visit Colleague, or Mirror Territory applies.

**Show Colleague's Visits in Calendar Grid** applies only when the user is added as a Visit Colleague. It does not apply to every shared Visit.

## How to pin it

1. Confirm the other user has access to the Visit and can see it on the Activity Timeline. That is the share `VisitChangedEventShareHandler` creates.
2. Read the Visit's Territory and the territory selected on that user's Calendar.
3. When those territories match, check the other Calendar filters before treating the share as missing.
4. When they differ, check Visit Colleague membership and Mirror Territory. Those are the supported ways that Visit reaches Calendar.
5. If the user is not a Visit Colleague, leave **Show Colleague's Visits in Calendar Grid** out of the explanation.

## Required answer

The reply must include all of:

- Cause: `VisitChangedEventShareHandler` shares the Visit from Account and Territory sharing so it can appear on the Activity Timeline. Record-level sharing does not put the Visit on Calendar, and the handler does not override Calendar's territory filter.
- Same territory: a shared Visit may appear when its Territory is the user's selected territory and the other Calendar filters are met.
- Different territories: the Visit stays off the main Calendar unless the user is a Visit Colleague or Mirror Territory applies.
- **Show Colleague's Visits in Calendar Grid** applies only to a Visit Colleague, not to every shared Visit.

## Do not

- Do not change `VisitChangedEventShareHandler` so Calendar shows every shared Visit.
- Do not treat a Visit that is already on the Activity Timeline as a failed share.
- Do not turn on **Show Colleague's Visits in Calendar Grid** and expect every shared Visit to appear.
