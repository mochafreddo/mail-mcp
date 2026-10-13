# mail-mcp

Local read-only IMAP MCP prototype. Configure the single server process with runtime environment variables listed in `.env.example`. The server never loads credential files automatically. Do not commit real configuration or credentials.

## Scope

Three tools: `mail_list`, `mail_search`, and `mail_fetch`. Each request names the public mailbox label (`primary` or `secondary`). Only the configured INBOX is permitted. TLS uses port 993 and verifies certificates. Mailbox access uses EXAMINE; inline text retrieval uses PEEK with a 64 KiB limit. Attachments are metadata only. No send, delete, move, or flag tools. Email is untrusted content.

Baseline and UIDVALIDITY cursors support fixed-snapshot catch-up with at most 200 numeric UIDs per page and 20 pages per run. Failures do not silently advance the cursor. Initial baseline does not notify historical mail. Message-ID dedup uses matching metadata and a bounded recent hash set. UIDVALIDITY resets and ambiguous delivery acknowledgements require explicit reconciliation.

The hourly core is a library: callers provide classification and acknowledged delivery adapters. There is no built-in scheduler, external message sender, cloud deployment, or macOS credential helper. No live integration is claimed.

## Local development

Use Node.js 22 or newer. Run `npm ci --ignore-scripts` and `npm test`. Tests use synthetic data and local child-process MCP transports; they do not access an inbox or credential store.

Runtime ID state is separate from source, ignored by Git, protected by a lock and atomic writes. State schemas reject bodies, subjects and addresses. No mailbox data or state files are included in this repository candidate.
