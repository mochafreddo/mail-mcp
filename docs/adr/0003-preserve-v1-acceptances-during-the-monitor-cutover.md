# Preserve v1 acceptances during the monitor cutover

[ADR 0001](0001-retire-v1-monitor-into-v2-state.md) required both delivery collections to be empty. Acknowledging a v1 send appends to its acceptance history, so finishing pending work does not satisfy that condition. The one-time cutover carries confirmed acceptances into v2 so the monitor can recognize a previously accepted UID if it is offered again. The private v1 snapshot retains the original provider references for audit and the rollback check.

## Consequences

- The stopped v1 snapshot must be `READY` with no pending deliveries. Every acceptance must match exactly one UID in the completed range after `baselineUid` through `afterUid`, under the snapshot's account and UIDVALIDITY. Each v2 acceptance uses the v2 delivery ID and a SHA-256 hash of the exact original provider reference. Missing or ambiguous matches, duplicate IDs, or unconfirmed references block cutover.
- The v2 `delivered` collection starts empty because v1 acceptance records lack the mail metadata required to reconstruct those keys. A previously notified message can still be offered if it returns under a different UID.
- The [operator procedure](../../README.md#one-time-conversion-from-the-version-1-monitor) checks the full acceptance history against the final stopped snapshot as well as the cursor. Once v2 state changes, recovery proceeds from the latest v2 state.
