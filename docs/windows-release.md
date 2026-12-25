# Build and check the Windows launcher

[Setup from source](https://github.com/mochafreddo/mail-mcp/issues/12) replaces this design. The page stays until that issue removes the launcher.

Keep the Windows release on hold. A signed launcher and a per-user credential do not demonstrate application-exclusive access. [Microsoft documents that CredRead uses the caller's logon session](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credreadw). Another desktop process running as the employee can read, replace, or delete generic credentials and can use the same user's DPAPI keys. Even [Credential Locker permits desktop access across lockers](https://learn.microsoft.com/en-us/windows/apps/develop/security/credential-locker). Verify isolation against another process under the same user before advertising support.

## On-demand security service

The [portable broker](../native/windows/broker.h) implements the connection lifetime and admission rules for synthetic tests. It has no Windows service host, installer, authenticated transport or production identity adapter yet. Keep both the installer platform check and the launcher's `APPLICATION_ISOLATION_REQUIRED` restriction. The only existing credential operation allowed in the desktop launcher is confirmed legacy removal. Never import an employee-logon credential into the service.

### Check a local pipe peer

Use the [Windows peer checks](../native/windows/pipe-peer.h) only on a fresh local pipe with `PIPE_REJECT_REMOTE_CLIENTS` and a local `\\.\pipe\` path. Acquire the expected process handles independently before the connection. Keep them open through the request with query and synchronization rights. Never open the expected process from a PID reported by the pipe or request.

On the client, call `verifyServicePeer` before sending anything. On a service thread without an impersonation token, read one complete request. Give that thread exclusive use of the connection. Call `verifyRequestPeer` before another read or reconnect. Supply the employee SID from protected approval. Windows [impersonates the sender of the last message read](https://learn.microsoft.com/en-us/windows/win32/api/namedpipeapi/nf-namedpipeapi-impersonatenamedpipeclient). The check opens that token, reverts immediately, and returns its user SID only if the SID and live client match. A failed revert terminates the process.

Use the result only for `observed.employeeSid`. A matching endpoint PID cannot rule out a duplicated handle or relay. Keep every other admission requirement independent, including channel verification and caller isolation.

### Required Windows implementation

1. Have an administrator install the signed, versioned local service with a dedicated restricted identity and demand start. Grant approved clients start access only. Do not run it at boot or schedule polling. Start it for the first connection, expire a startup with no connection, and exit after the last request finishes, including on denial or failure. A connection racing shutdown must open a new instance after the old one has stopped. Never replay a mutation on an ambiguous disconnect.
2. Verify both endpoints of a local-only channel. Derive the employee SID from the authenticated OS session. Bind the actual live client, operation and release to a protected approval for that employee before any credential access. The setup principal may request only approved enrollment operations. A client entry, registration UUID, parent PID or signed launcher alone proves no caller identity. Reject clients that cannot prevent same-user injection, relay or control through writable startup settings. Obtain the admission facts inside the service. Never accept them from a request or environment variable.
3. Keep the verified Node worker and private credential pipe inside the service identity. Only the service may read and write its Credential Manager records, one per employee SID. Never pass the password to the desktop relay. Prove protected local input and confirmation for enrollment, repair, existing-account reuse and removal. Deny access if secure input or private storage is unavailable.
4. Keep client registrations and the installation receipt with the employee. The existing parent monitor remains the only writer of delivery history under the employee's local application data directory, keyed by account. Resolve the same employee profile for the worker from the verified SID before computing the runtime digest. Never use the service account's home or accept a caller-supplied state path. The current worker uses its own home, so this integration remains a release prerequisite.
5. Allow concurrent reads. Return `SERVICE_BUSY` for a conflicting operation until that employee's active reads or credential change finish. Stop parent schedules and drain all clients before changing the shared service version. Install the verified next version beside the active one. Switch the service and installer-owned registrations together under the installation recovery record. On failure restore the prior verified pair. Preserve the cursor and delivery history. Full removal deletes only the confirmed employee's service credential and owned state. Retention keeps both. Remove the shared service only with separate administrator approval after all employee bindings have been cleared.

### Evidence required before enabling Windows

On a clean Windows device verify first connection, startup timeout, disconnect, crash, restart after reboot, interrupted updates, rollback and removal with two employees. Test a different desktop app under the same user, direct launcher invocation, spoofed pipe peers, substituted client, stale release, redirected handles and accessible worker memory. Verify denial before vault access and no password or MCP result leakage. Check each supported client's isolation and credential-free unattended restart separately. A passing portable test cannot establish these Windows properties.

## Prepare a candidate

1. Use a clean Windows x64 build machine with the MSVC x64 developer shell, the Windows SDK with C++/WinRT, and the repository's pinned Node version. Use a clean checkout at the release commit. Keep employee settings, mail, and credentials off the build machine.
2. Verify the Node executable against the publisher's signed checksums. Obtain the SHA-256 digest of the release signer's DER certificate through an independent trusted channel. Never take either pin from the package under test.
3. Prepare a fresh production dependency tree using the lockfile. Use only production dependencies and disable installation scripts. The packager includes the contents of that tree. Review the selected modules and files before signing.
4. Set `$out` to an unused absolute path. Run the following commands at the repository root. The build creates a version directory under `$out`. A failed build leaves the candidate for inspection. Choose a fresh output path for a retry.

```powershell
npm ci --omit=dev --ignore-scripts
.\native\windows\build.ps1 -Out $out -NodeSha256 $nodePin -PublisherSha256 $publisherPin
```

5. Review `release.h` outside the version directory. Compare the file list with the employee entry point, its relative imports, and the locked production dependencies. Verify that no account data, runtime override, or extra executable is present. The launcher embeds the approved hashes and certificate pin.
6. Have the release signer sign and timestamp `MailMcp.exe` with Authenticode. Set `$root` to the version directory. Run the trusted repository copy of the check script. It checks the signature and pinned signer before invoking the credential-free `--verify` mode. This mode checks the launcher and every payload file without starting Node.
7. Package only the version directory. Record the archive digest in independently authenticated release metadata. Check that digest before extracting. Reject links and unsafe archive paths.

```powershell
.\native\windows\check.ps1 -Root $root -PublisherSha256 $publisherPin
```

## Test installation after service integration

Keep these device tests on hold until the isolated service exists. Have an authorized installer place the verified version directory under the system x64 Program Files folder at `MailMcp\<version>`. Ensure only administrators and SYSTEM can write the installation, including its ancestors. Keep each version immutable while in use. The runtime trusts those permissions to prevent replacement between verification and launch. Run the trusted check again there. Employees need no developer tools. Run the launcher as the employee without elevation.

## Check setup and maintenance

Use a disposable account and the [shared setup procedure](employee-setup.md). Keep traces free of real addresses, secrets, and mail.

1. Run `--setup <base64url-encoded JSON scope>`. Enter the full email address and dedicated POP3/IMAP password in the Windows prompt. Review the discovered account and receipt boundary before saving. Verify the metadata-only MCP call separately. Confirm that the server examines INBOX read-only without fetching messages.
2. Verify rejection of a modified launcher, wrong signer, changed or extra files, linked directories, and another pipe client. Check that integrity failures occur before credential access. Set each of `NODE_OPTIONS`, `NODE_PATH`, `NODE_EXTRA_CA_CERTS`, `MAIL_MCP_CONFIG`, and `MAIL_MCP_PIPE` in the parent separately. Confirm the launcher rejects each override before reading credentials.
3. Run `--repair` to replace the password. Test cancellation, a different account, failed login, access denial, process interruption, and a changed mailbox generation. Verify the old record still works after each failure. The service writes the password and profile together in one local Credential Manager item only after successful discovery and child exit. It keeps registrations and delivery state outside this operation.
4. Run `--remove-credential` to preview the account and dedicated item. Decline once and verify that nothing changed. Confirm and repeat. Check the service record for the authenticated employee. The legacy desktop cleanup targets only `MailMcp/Bizmeka/employee/v1` and its embedded profile. Preserve this item when retaining the profile for reinstallation. Client registrations, delivery history, and installed files require separate maintenance. Check that unrelated credentials and server mail remain intact.

## Run synthetic checks

Run `node --test test/windows-package.test.js`. On macOS, run `node --test test/windows-portable.test.js` for the C++20 session and broker tests. The Windows build runs both tests, `test/windows-peer.cpp` for a local pipe between two test processes, and `test/windows-native.cpp` for the JSON exchange. Windows CI also checks that the unsigned launcher refuses employee sessions. Run the pipe test on Windows to confirm rejection of a wrong process on either side, a wrong SID, and anonymous access. Verify the installed service and its clients, Windows signatures, the native prompt, DPAPI, and real credential operations on a device.
