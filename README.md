# Read-only Mail MCP

A local stdio MCP server for a single administrator-configured IMAP INBOX. Requires macOS for the optional native Keychain bridge and Node.js 26 or later. This repository contains synthetic examples only; no live account is configured.

## Development

Run `npm ci`, `npm run typecheck`, and `npm test`. Dependencies are pinned in package-lock.json and resolved from the official npm registry. Tests use injected clients, in-memory MCP, synthetic loopback IMAP, and temporary local files. They never connect to a real mail service or access Keychain. The two wire tests require permission to listen on 127.0.0.1.

`npm start` exposes only `mail_list`, `mail_search`, and `mail_fetch`. Tool arguments cannot select credentials, servers, executables or mailboxes. Administrator environment variables are documented in `.env.example`; files are not automatically loaded. Passwords belong only in the process environment supplied by a secure launcher, never in source or command arguments. TLS certificate validation is mandatory on port 993. Mail content is untrusted data.

The backend opens INBOX with EXAMINE/readOnly, requests inline content using PEEK and checks Seen preservation. It does not send mail, delete messages, change flags, fetch attachments, or follow links. A read operation still creates an authenticated server session and may create server audit records.

Metadata windows contain at most 200 UIDs, search returns at most 5 results, and output is schema-checked and capped. The example receipt cutoff is 2026-01-01 midnight UTC. `MAIL_MCP_START_UTC` accepts an ISO UTC midnight; `MAIL_MCP_TIME_ZONE` supports only Etc/UTC. Changing the cutoff requires a new explicitly initialized workflow state. Sender Date never determines eligibility.

## Separate backend and workflow builds

`npm run build:backend` compiles a fixed native helper and hashes its backend payload. `npm run build:workflow` creates the separate workflow bundle. Output is ignored under split-stage/. Existing targets are never overwritten. Builds use config/example.json by default, whose nonexistent install and Keychain paths deliberately prevent live credential access. To prepare a real local build, copy it to ignored config/local.json and set `MAIL_MCP_BUILD_CONFIG` to that absolute path. It contains only local nonsecret settings. Do not enter passwords there. The helper receives connection settings compiled from this reviewed configuration and only accepts the primary alias. Installation, Keychain authorization, credential storage, tunnels and automatic startup require separate explicit approval; build commands do none of those actions.

The native helper verifies all backend files against the embedded manifest digest and rejects missing, modified, extra or symlinked files. Stage helpers permit integrity/self tests but reject credential access. Workflow code is excluded from the backend payload; backend dependencies and credentials are excluded from the workflow payload. This prevents workflow changes from changing the approved backend binary. Protect installed files against writes before any real deployment.

The workflow client uses administrator `MAIL_MCP_BRIDGE` (absolute executable path) and `MAIL_MCP_STATE_PATH` (default ~/.local/state/mail-mcp/mailbox-v2.json). Tools cannot change these paths. Create the private state parent directory before use. The workflow starts only with an explicit UIDVALIDITY and afterUid 0; it never silently skips to the latest message. It stores IDs/checkpoints, not message bodies. Delivery reserve/ack bookkeeping does not send messages. An ambiguous send remains blocked until reconciled; the external parent must provide actual send acceptance evidence. Test fixture text and credentials are synthetic.

This local MCP does not by itself connect a cloud assistant. No tunnel, credentials, background service or cloud access is provisioned by this repository. Live mail and cloud tool invocation must be verified separately before calling a connection complete.
