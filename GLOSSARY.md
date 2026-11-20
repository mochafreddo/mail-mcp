# Glossary

Domain terms used in the code, tests and reviews of this repository.

**INBOX connection**: the read-only INBOX connection one MCP session uses, and its lifecycle. It authenticates at most once (one authentication command, never a retry or reconnect), examines INBOX read-only for every read, and times out a read after 30 seconds. Once it is closed, has failed or has timed out, it never connects again, and any IMAP command still pending is refused with `SESSION_CLOSED` before it is sent. Server and library errors leave it only as fixed codes. Implemented by `openInboxConnection` in `src/typed/inbox-connection.ts`. _Avoid_: session (overloaded with the MCP session), client.

**catch-up**: the backend operations that follow INBOX by cursor and bounded UID window (`inspect`, `page`, `windowBody`), so the workflow can process every message that arrived since its checkpoint. Implemented by `catchupRead` in `src/typed/catchup-read.ts`, the only read operations in the backend payload. The diagnostic recent reads (`recentRead`, the latest at most five messages) are not catch-up.

**receipt boundary**: the fixed UTC instant (`startBoundary` in the runtime config) before which mail is never listed or fetched. It is compared with the server receipt time (IMAP INTERNALDATE), never the sender's Date header. A message whose receipt time is missing or invalid is refused, not assumed inside. Catch-up enforces it when listing a page and again before fetching a body; the backend server checks its output against it independently.

**diagnostic snapshot**: the read-only value an INBOX connection reports about its authentication: the number of connection attempts, the observed authentication method and command count, and the classified failure (fixed enums only, never server text). Read with `connection.diagnostics()`; the diagnostic harness returns it to the caller.
