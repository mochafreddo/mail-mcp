# Client registration

[Setup](employee-setup.md) calls [client-registration.js](../src/client-registration.js) for each app the user chose. These functions do not install apps.

## Clients

The tests simulate both operating systems with temporary homes and placeholder executables. No real client has been verified yet with a server that setup installed. Native Windows path handling and permissions remain unverified.

| Client | User settings | Reload and check |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/mcp/) | `~/.codex/config.toml` | Start a new session and check `/mcp`. |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `~/.claude.json` | Restart the session and check `/mcp`. |
| [Cursor](https://cursor.com/docs/context/mcp) | `~/.cursor/mcp.json` | Reload the window and check that the server is enabled in MCP settings. |
| [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) | `~/Library/Application Support/Claude/claude_desktop_config.json` or `%APPDATA%/Claude/claude_desktop_config.json` | Quit the app completely, restart it, and inspect the tools menu. |

A client acceptance check requires the client itself to list the tools and call only `mail_status` with empty arguments.

## Installer interface

- `detectClients({platform, home, binDirs, appDirs, appData, localAppData})` returns `{client, file, detected}` for each candidate. The platform is `darwin` or `win32`. Paths are absolute and canonical. The caller supplies CLI search directories and macOS application directories such as `/Applications`. Windows defaults to the home directory's roaming and local AppData folders. Detection covers known executable locations only. Custom profiles and Store packages can require manual setup.
- Setup stores a fresh nonsecret UUID as `registrationId` per client before the first write. It keeps that ID with the `verifiedServer: {command, args}` it registered, for retries and removal. The command is an absolute executable path. Neither field may contain credentials. The entry includes the ID in `env.MAIL_MCP_REGISTRATION`, because a matching command alone cannot distinguish a manual registration.
- Preview, registration and removal use the same ownership check. It excludes one exact match for the saved command, arguments and ID, then checks the remaining settings. If the ID still appears, another table claims the same name alongside the owned entry, or an edited `mail-mcp` entry still points to the installed command, it stops before changing settings.
- `changeRegistration(options)` adds `client`, `registrationId`, `verifiedServer`, `action`, and `confirmed` to the detection inputs. Client IDs are `codex`, `claude-code`, `cursor`, and `claude-desktop`. Only `confirmed: true` allows a change. Action `register` returns `registered` for new and unchanged entries. Missing executables return `unavailable`. Action `remove` returns `removed` or `absent`. It works after either executable disappears and leaves the settings file in place.
- `previewRemoval(options)` reports the client, file, and status without writing. Only `owned` qualifies for removal.
- Changes return `cancelled` without consent and `invalid` for rejected input or file errors. A conflicting registration stays intact.

If a new version changes the start command, setup removes the entry it wrote before and registers the new one under the same ID.

## Concurrent saves and recovery

Close clients and editors before writing. The writer stages the complete settings in a private sibling directory with the suffix `.mail-mcp`. It checks hard-link support before moving an existing file there. It compares the moved file with the original input and restores a concurrent edit on mismatch. A hard link publishes the complete new settings only if the destination is still free. A competing save at that path wins.

The settings path can be briefly absent between the move and publication. The operation does not guarantee uninterrupted reads or protect against a writer that keeps an old file descriptor open. The filesystem must support hard links. The recovery directory can contain sensitive settings. It must stay private and out of support reports.

After an interruption, a preview reports `invalid` while recovery is pending. Running setup again retries the action with the same ID. The writer restores the original if the path is empty or keeps the published file if it exists. If another writer recreated the path before publication, the writer preserves both copies and reports a conflict. Have the client owner reconcile the live settings with the private original before clearing the recovery directory.

## Manual registration

JSON files use `mcpServers["mail-mcp"]`. The writer preserves unrelated values and reformats JSON. Codex uses `[mcp_servers.mail-mcp]`. The writer preserves bare tables, quoted project paths, scalar assignments, single-line JSON string arrays for `args`, and single-line `env` tables with string values. Removal requires the exact generated block at the end or before a new table. Complex TOML, duplicate JSON keys, links, and edited registrations can require manual review.

For another client, run setup first with at least one supported client. Then add a local stdio server named `mail-mcp` through the other client's settings. Copy only `command` and `args` from `registrations.<client>.server` in `~/.mail-mcp/receipt.json`, without a registration ID or password. Setup does not track this entry, so remove it by hand. An existing name requires review before any change.
