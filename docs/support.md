# Report a Mail MCP problem

Classify the case locally before you search GitHub. Never fetch mail to diagnose a report. Keep account details, credentials, message data, logs, paths, hosts, screenshots, settings, and conversations out of the command and GitHub.

## Choose a private channel first

- For a possible vulnerability, use [private vulnerability reporting](https://github.com/mochafreddo/mail-mcp/security/advisories/new) only if enabled. The repository reported it disabled on 2026-12-18. If unavailable, stop and contact your security team privately. Never open a public issue.
- For employee-specific problems, suspected exposure, or uncertainty, contact internal support. Keep these cases out of public search even if you can remove identifying details.
- Only proceed for a general installation or usage failure. Confirm that the employee wants help reporting it. Explain that GitHub shows the posting account publicly.

With explicit authorization, a repository administrator can enable private vulnerability reporting in the repository's security settings. Verify with `gh api repos/mochafreddo/mail-mcp/private-vulnerability-reporting --jq .enabled`. Require `true` before directing anyone to that form.

## Prepare a local draft

From the matching release's source directory, run `node src/support.js` with Node 26 or later. This works before MCP starts and needs no mail configuration or installed project dependencies. Enter one JSON line.

```json
{"kind":"ordinary","os":"windows","arch":"x64","agent":"codex","stage":"install","code":"EACCES"}
```

Use only the following values. The command takes the version from the package and generates reproduction steps from the failed stage.

- `kind` accepts `ordinary`, `security`, or `sensitive`. Only `ordinary` produces a draft.
- `os` accepts `windows` or `macos`.
- `arch` accepts `x64` or `arm64`.
- `agent` accepts `codex`, `claude-code`, `claude-desktop`, `cursor`, or `other`.
- `stage` accepts `install`, `register`, `connect`, `start`, `search`, `read`, or `monitor`.
- `code` accepts `EACCES`, `EPERM`, `ENOENT`, `ETIMEDOUT`, `AUTH_FAILED`, `IMAP_UNAVAILABLE`, `SESSION_CLOSED`, or `REQUEST_OR_OUTPUT_REJECTED`. For installer failures, the [draft validator](../src/support.js) also accepts fixed installer error codes. Use `UNKNOWN` for other codes.

Stop for `private-security` or `internal-support`. Follow the private instructions above.

## Search and submit once

1. For an ordinary case, run `node src/support.js --report` with the same input. Keep standard input open. The command uses the existing GitHub CLI session to search public issue titles.
2. For `duplicates`, share the candidate links with the employee. For `draft`, give them the unsent title and body. Search or posting was unavailable.
3. If the command shows a preview, show the employee the exact destination, title, and body. Ask for explicit approval to publish them. For any edit, cancel and start again.
4. Only after approval, enter `POST ` followed by the displayed challenge on one line in that process. Any other answer or end of input cancels.
5. For `posted`, share the verified URL. For `unknown`, stop. Check the destination for the issue and compare its contents before considering another attempt. Treat interruption after approval the same way. Never retry automatically. The CLI reserves a fingerprint of the approved draft in the local Mail MCP directory before submission. A definitive refusal releases it. After a successful or uncertain request, another run can still find duplicates but cannot repost the same draft. Ask support to reconcile the attempt if no issue appears.
