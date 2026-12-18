# Agent-assisted employee setup

Approved design for [issue #8](https://github.com/mochafreddo/mail-mcp/issues/8). Platform and client support require verification before release.

## Confirmed scope

An employee without development experience gives an agent the repository location and asks for help installing Mail MCP. The agent follows the repository instructions, runs the installer, connects the selected client and checks that the employee can use it. The employee authenticates and grants permissions directly. Installation, activation and successful use are distinct outcomes.

Each employee runs Mail MCP locally on Windows or macOS against their own mailbox. This keeps credentials on the employee's device and avoids operating a central service with access to multiple mailboxes. It requires supporting installation and updates on each device.

Use one setup procedure with client-specific registration. Initial integration candidates are Claude Code, Codex, Cursor and Claude Desktop. Verify setup capabilities separately from the ability to use an already registered server.

Employees can ask for lists, searches and message text in natural language. The agent can draft a reply without sending it. Reading mail does not require enabling the monitor. Notifications are optional.

The repository is public. Employees can read setup instructions without a GitHub account. The agent helps report installation and usage problems as issues. A support report is separate from mail notifications. Issues in this repository are public.

## Bizmeka EZ prerequisites

The [provider's mail manual](https://ezportal.bizmeka.com/help/ko/gw-docs/PRO_000178.html) describes the separate POP3/IMAP password in section 1.16 and country restrictions in section 1.11. Employees need IMAP access, their full email address and the POP3/IMAP password. Employees who already use a mail client may have configured this password. Changing it can require updating other clients. The webmail password is not the credential to enter.

## Distribution and setup

The public release targets any Bizmeka EZ user. Keep organization-specific domains and settings out of the distribution. Maintainers publish verified Windows and macOS binaries. The agent verifies the selected release before installation. Employees need neither a GitHub account nor a development toolchain to install it.

The agent identifies the platform and guides the employee through the prerequisites using an illustrated Korean guide. The employee enters the full address and dedicated password in the local installer's secure interface. The installer discovers mailbox metadata and chooses local paths. The agent registers the server, checks the connection and explains how to use it.

Verify release signatures and integrity before execution. Store the dedicated password in macOS Keychain or Windows Credential Manager. Bind access to the approved account and verified application. Reject tampered code or settings before reading credentials. A shared binary replaces account-specific builds, so the release must demonstrate these protections on each platform. Never expose the password to the agent.

Detect installed clients and preselect the current one. Register only the user's choices. Verify automatic registration for each initial candidate before claiming support. Document manual registration for other compatible clients.

Before the first connection, explain that mail returned to the selected agent may reach its AI provider. Ask the employee to check workplace policy and confirm the client and scope. Explain that the dedicated password stays on the device.

Check integrity, credential access, authentication, read-only INBOX access and a metadata-only MCP call. Discover the mailbox generation without fetching individual messages. Report the last successful step. Leave subject and body retrieval to an explicit user request or an authorized automation.

## Reading and notifications

Offer all INBOX history by default for new accounts, with alternatives of one year, three months or a chosen start date. Resolve a relative period once at setup and show the resulting date and time zone before activation. Keep that receipt boundary fixed so earlier results remain accessible. Read on demand without downloading a mailbox in advance. Preserve existing receipt boundaries on upgrade.

Support filters for sender, subject, receipt date range, read status and body keywords. Prefer verified server search capabilities and bound any message retrieval. Return a continuation that preserves unreturned matches within a page. Distinguish incomplete results from a completed search with no matches. The agent must disclose partial coverage.

Keep notifications off until requested. On first activation, record the mailbox generation and current UID baseline so existing mail stays silent even when all history is readable. Resume retained delivery state when reinstalling or updating. Never silently reset a cursor or accept a changed mailbox generation.

Use the selected agent's automation only when it supports scheduling and verified delivery. Let the user select the interval and destination. The agent schedules and sends, while Mail MCP owns the cursor and delivery history. An uncertain delivery must not trigger an automatic resend. Clients without suitable automation retain on-demand access. Mail MCP runs no scheduler or always-on daemon. The Windows-only [on-demand security service](windows-release.md#on-demand-security-service) requires administrator approval at installation, starts for a local connection and stops after the last connection closes. Support remains blocked until Windows isolation tests pass.

## Maintenance

The agent assists with repair and credential changes. Announce available updates and changes, then wait for consent. Preserve configuration and delivery history across updates and restore the previous working version if verification fails.

Offer complete removal by default and a choice to retain settings and history for reinstallation. Preview the exact items and obtain confirmation before deletion. Remove only Mail MCP's own registrations, files and dedicated credentials. Never delete server mail or credentials shared with other applications.

## Support reports

The agent checks for sensitive information and security issues before any public lookup. For ordinary installation and usage failures, it searches for duplicates using safe fields. Point to existing issues when applicable. For a new issue, show the exact proposed public report and obtain approval before posting. If posting is unavailable, provide the sanitized draft. Route security vulnerabilities and sensitive incidents privately.

Allow only OS and architecture, application version, agent type, failed step, standard error code and sanitized reproduction steps. Exclude names, email addresses, credentials, message data, internal hosts, local paths, raw logs, configuration files, conversations and screenshots.

Use GitHub private vulnerability reporting for security flaws. Direct sensitive employee-specific cases to internal support. Never fall back to a public issue when a private channel is unavailable.

## Acceptance checks

Exercise the installer and maintenance commands on each target OS, including interrupted setup, repeat installation, tamper rejection before credential access, rollback and selective removal. Verify client registration without overwriting unrelated settings. Check the installation probe against a test mailbox that records every request.

Through MCP list, search and fetch, test a fixed date across a month change, messages on both sides of the boundary, more than five matches in one UID window, multiple windows, interrupted searches and preservation of read status. Verify provider search behavior before advertising coverage.

Exercise notification activation, restart and ambiguous delivery through the monitor and scheduler. Check diagnostic output, duplicate searches and proposed reports with synthetic sensitive values. Verify that no issue is sent before approval and that private cases never reach public search or submission.
