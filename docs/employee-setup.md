# Employee setup

This page describes how setup from source works and where its protection ends. [Issue #8](https://github.com/mochafreddo/mail-mcp/issues/8) holds the scope and the reasons. Agents follow [agent setup](agent-setup.md) for the steps. macOS setup is implemented but not yet tried with a real mailbox or on a Mac without developer tools. [Issue #12](https://github.com/mochafreddo/mail-mcp/issues/12) adds Windows.

## What setup installs

Setup needs no administrator rights, compiler, signed installer or existing Node.js. It uses one directory per user.

| Path | Content |
| --- | --- |
| `~/.mail-mcp/app` | Node.js, the server source and its production dependencies |
| `~/.mail-mcp/receipt.json` | Address, mailbox generation, receipt boundary, saving choice and client registrations. Never the password. |
| Login Keychain, service `io.github.mochafreddo.mail-mcp` | The password, only if the user chose to save it |
| Settings of each chosen client | One `mail-mcp` entry |

1. [`setup.sh`](../setup.sh) downloads the Node.js archive named in [`node.sha256`](../node.sha256) and refuses it when the SHA-256 differs.
2. [`bootstrap.js`](../src/bootstrap.js) builds a new copy beside the installed one and installs the versions in `package-lock.json` with install scripts off. npm ignores personal npm settings and refuses a package that does not match the lockfile. The new copy then replaces the installed one. A failure before that leaves the installed copy in place.
3. [`setup.js`](../src/setup.js) asks for the choices in system dialogs, signs in once, deletes the saved password if the user chose not to save it and removes the registrations of clients that are no longer chosen. It then writes the receipt, checks that the installed server starts and registers the chosen clients.

Only one setup or removal runs at a time. Running setup again is the way to update, repair, change the password or change the saving choice. It keeps the account, the clients and the receipt boundary unless the command names other clients or another start date. To use another account, remove Mail MCP first. A bad update is fixed by installing the earlier commit.

## Password

The user enters the dedicated POP3/IMAP password in a dialog. Setup accepts 1 to 256 characters without line breaks. It passes the password to macOS tools through standard input, so it does not appear in process arguments.

- **Not saved (default).** Each server process asks once, on the first mail call, and keeps the password in memory until it exits. Calls that arrive meanwhile share the same dialog.
- **Saved.** The server reads the password from the login Keychain. Choosing not to save on a later run deletes it.

A mail call waits 25 seconds for an open dialog and then returns `PASSWORD_PENDING`. The dialog stays open, and the next call uses the answer. This wait does not count toward the 30-second read limit. Cancelling returns `USER_CANCELLED`. After the mail server rejects a password, the server forgets it, and the next call asks again.

## Protection limit

The boundary is the OS user account. A program or an agent with shell access that runs as the same user can read a saved password, read server memory or change the installed code. That includes an agent misled by text in a mail. Bizmeka uses the same password for sending mail, so assume that a stolen password can also send mail. Setup states this before the first password dialog and recommends a long password used nowhere else and the provider's country restriction.

Mail returned to a client can reach its AI provider. Setup states this with the chosen clients and the start date.

## Bizmeka EZ prerequisites

The [provider's mail manual](https://ezportal.bizmeka.com/help/ko/gw-docs/PRO_000178.html) describes the separate POP3/IMAP password in section 1.16 and country restrictions in section 1.11. Users need IMAP access, their full email address and that password. Changing it can require updating other mail clients. The webmail password is not the credential to enter.

## Reading

Setup offers all INBOX history by default, one year, three months or a start date. A relative period is resolved once, shown as a date with its time zone and then stays fixed. The server refuses a changed mailbox generation until the user runs setup again and accepts it.

List, search and fetch are read-only. Each retrieval is bounded, and partial coverage is reported.

## Removal

After confirmation, the remove command deletes the saved password, the registrations setup made, the receipt and the installed copy. It leaves other client settings and the mail on the server unchanged. If a registration was edited, removal deletes the saved password, keeps the receipt and the installed copy, and names the client. Fix that entry and run the command again.
