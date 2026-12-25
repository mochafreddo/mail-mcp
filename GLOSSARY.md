# Glossary

Domain terms used in the code, tests and reviews of this repository.

**INBOX connection**: a read-only connection to INBOX and its lifecycle. It authenticates at most once (one authentication command, never a retry or reconnect), opens INBOX read-only, and times out a read after 30 seconds. Once it is closed, has failed or has timed out, it never connects again, and any IMAP command still pending is refused with `SESSION_CLOSED` before it is sent. Server and library errors leave it only as fixed codes. The operator server uses one for its whole MCP session. The employee server asks for the password or reads the saved one before its first connection, and runs one read at a time. When a connection it has already used is closed or lost, it opens a new one and repeats that read once, unless the mail server rejected the password. Implemented by `openInboxConnection` in `src/typed/inbox-connection.ts`. _Avoid_: session (overloaded with the MCP session), client.

**catch-up**: the backend operations that follow INBOX by cursor and bounded UID window (`inspect`, `page`, `windowBody`), so the workflow can process every message that arrived since its checkpoint. Implemented by `catchupRead` in `src/typed/catchup-read.ts`, the only read operations in the backend payload. The diagnostic recent reads (`recentRead`, the latest at most five messages) are not catch-up.

**UID window**: the interval for one catch-up page under a single UIDVALIDITY, excluding its lower UID bound and including its upper UID bound. Its width is at most 200 UID positions.

**catch-up adapter**: the monitor's way of reaching catch-up in the separate backend process, for the duration of one monitor request. It hides the backend's tool names and argument shapes, checks every page and body against the backend's output contract, and turns a backend refusal into its fixed code. It does not decide which codes reach the monitor's caller, and the monitor still checks cursor continuity itself, whatever adapter it is given. _Avoid_: backend client (the transport it is built on), MCP client.

**receipt boundary**: the fixed UTC instant (`startBoundary` in the runtime config) before which mail is never listed or fetched. It is compared with the server receipt time (IMAP INTERNALDATE), never the sender's Date header. A message whose receipt time is missing or invalid is refused, not assumed inside. Catch-up enforces it when listing a page and again before fetching a body; the backend server checks its output against it independently. It applies to the monitor too: a message above the UID baseline but received before the boundary (for example, old mail moved into INBOX) is not notified. On-demand reads share the same boundary, so such a message cannot be listed or read on demand either; the retired version-1 monitor and its on-demand adapter had no receipt boundary.

**activation**: the operator step that points the parent agent's launcher at a newly installed version directory. Installing a version does not activate it, and rolling back is activating the previous directory again.

**monitor**: the long-running read-only process that follows INBOX by catch-up from its UID baseline and hands each eligible message to the parent for notification, recording delivery bookkeeping and IDs only. There is one monitor implementation; the deployed version-1 monitor is retired into it. _Avoid_: workflow (the name of its implementation module, not the concept), watcher.

**UID baseline**: the UID after which a monitor covers every message in INBOX under one UIDVALIDITY. Set once when the monitor is initialized; afterwards only the cursor advances past it, and an upgrade or rollback never resets or re-bootstraps it. Coverage is UIDs above the baseline intersected with the receipt boundary. _Avoid_: checkpoint (the cursor's current position, not its starting point).

**mailbox generation**: the lifetime of an INBOX UID namespace identified by one UIDVALIDITY value. A UID identifies a message within that generation, even after the message is expunged.

**UIDNEXT regression**: an observation under the same **mailbox generation** in which the reported next UID falls below a previously observed next UID. A reported next UID at or below the saved cursor is evidence of a continuity conflict.

**diagnostic snapshot**: the read-only value an INBOX connection reports about its authentication: the number of connection attempts, the observed authentication method and command count, and the classified failure (fixed enums only, never server text). Read with `connection.diagnostics()`; the diagnostic harness returns it to the caller.

**alert acceptance**: confirmation by the messaging service that it accepted an incident or recovery alert for its intended destination. A service message ID or official message record ties the confirmation to the send attempt, destination, and alert content.

**support report**: an employee's report of a problem installing or using Mail MCP for maintainers to investigate. It is separate from mail notifications and operational alerts.

**notification start**: the point at which a user first enables notifications for an INBOX. Its **UID baseline** excludes existing mail from notifications even when the user can read that mail on demand.
