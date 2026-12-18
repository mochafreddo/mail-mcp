# Client registration

[Employee setup](employee-setup.md) separates registration, activation, and use. The installer can call [client-registration.js](../src/client-registration.js) for one confirmed client at a time. These functions do not install clients or verify releases.

## Verification limits

The tests simulate both operating systems with temporary homes and placeholder client executables. A real MCP SDK client launches a controlled stdio server. No native client has demonstrated automatic setup, discovery, or access to an installed server on either OS. Native Windows path handling, permissions, and application packaging remain unverified.

| Client | User settings | Manual activation check |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/mcp/) | `~/.codex/config.toml` | Start a new session and check `/mcp`. |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `~/.claude.json` | Restart the session and check `/mcp`. |
| [Cursor](https://cursor.com/docs/context/mcp) | `~/.cursor/mcp.json` | Reload the window and check that the server is enabled in MCP settings. |
| [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) | `~/Library/Application Support/Claude/claude_desktop_config.json` or `%APPDATA%/Claude/claude_desktop_config.json` | Quit the app completely, restart it, and inspect the tools menu. |

A client acceptance check requires the client itself to list the tools and call only `mail_status` with empty arguments. The employee confirms the client, data scope, and workplace policy before connection. Mail returned to the agent may reach its AI provider.

## Installer interface

- `detectClients({platform, home, binDirs, appDirs, appData, localAppData, current})` returns `{client, file, detected, suggested}` for each candidate. The platform is `darwin` or `win32`. Paths are absolute and canonical. The caller supplies CLI search directories and macOS application directories such as `/Applications`. Windows defaults to the home directory's roaming and local AppData folders. Detection covers known executable locations only. Custom profiles and Store packages can require manual setup. The current client is a caller hint. A suggestion grants no permission.
- The installer stores a fresh nonsecret UUID as `registrationId` per client before the first write. It retains the original `verifiedServer: {command, args}` with that ID for retries and removal. The command is an absolute executable path. The caller verifies the release and arguments before registration and each probe. Neither field may contain credentials. The entry includes the ID in `env.MAIL_MCP_REGISTRATION`. The installer owns the receipt because a matching command alone cannot distinguish a manual registration.
- `changeRegistration(options)` adds `client`, `registrationId`, `verifiedServer`, `action`, and `confirmed` to the detection inputs. Client IDs are `codex`, `claude-code`, `cursor`, and `claude-desktop`. Only `confirmed: true` allows a change. Action `register` returns `registered` for new and unchanged entries. Missing executables return `unavailable`.
- `previewRemoval(options)` reports the client, file, and status without writing. Only `owned` qualifies for removal. After a separate confirmation, action `remove` checks the receipt again and returns `removed` or `absent`. Removal works after either executable disappears. It leaves the settings file in place.
- Both actions leave conflicting entries alone. Results include `cancelled`, `conflict`, and `invalid` for missing consent, conflicting state, and rejected input or file errors. The installer serializes changes and closes clients and editors before writing. The module checks the original contents again before atomic replacement. Another writer can still race the final rename.
- `await probeRegistration(options)` requires confirmation and matching settings. It launches only the caller's verified command and discards tool output. Results are `cancelled`, `conflict`, `missing`, `failed`, or `responded`. A response proves only that the SDK found the tool and received a non-error reply. Mailbox authentication needs its own check.

## Manual registration

JSON files use `mcpServers["mail-mcp"]`. The writer preserves unrelated values and reformats JSON. Codex uses `[mcp_servers.mail-mcp]`. The writer appends a table after simple bare tables, scalar assignments, and single-line JSON string arrays for `args`. Removal requires the exact generated suffix. Complex TOML, duplicate JSON keys, links, and edited registrations can require manual review.

For manual setup, the client owner adds a local stdio server named `mail-mcp` through the client's settings. The owner uses the verified command and argument list, without a registration ID or password. An existing name requires review before any change. The client owner also removes manual entries.
