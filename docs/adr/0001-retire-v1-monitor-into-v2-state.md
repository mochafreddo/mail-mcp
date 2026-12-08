# Retire the deployed version-1 monitor into the in-repo version-2 monitor

[ADR 0003](0003-preserve-v1-acceptances-during-the-monitor-cutover.md) supersedes the empty acceptance history requirement below. The single active monitor, copied cursor, and rollback conditions still apply.

The deployed monitor lives outside this repository and keeps its own version-1 state, while the repository's monitor (`mailboxWorkflow`, version-2 state) does the same job. We converge on the in-repo version-2 monitor and retire version 1 with a one-time manual state conversion, rather than porting the version-1 adapter and keeping both schemas, because two schemas would hold the same cursor and delivery bookkeeping independently and every upgrade or rollback would have to keep them consistent.

## Consequences

- No general v1→v2 migration tool is built. The conversion is allowed only while the version-1 state is `READY` with no pending or accepted entries; it copies the cursor, sets the receipt boundary to local midnight of the baseline date, and is checked with the monitor's `status`. The existing `state:transfer` utility handles version 2 only and is not used for it.
- After conversion the monitor applies the receipt boundary as well as the UID baseline. On-demand listing, search and fetch apply the same receipt boundary within their UID windows. Mail received before the boundary remains ineligible for notification and on-demand reads even if it is later moved into INBOX.
- Returning to version 1 is possible only while the version-2 state still equals the conversion output. Any change to that state requires fixing forward.
