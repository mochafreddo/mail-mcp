# Build and check the Windows launcher

Keep the Windows release on hold. A signed launcher and a per-user credential do not demonstrate application-exclusive access. [Microsoft documents that CredRead uses the caller's logon session](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credreadw). Another desktop process running as the employee can read, replace, or delete generic credentials and can use the same user's DPAPI keys. Even [Credential Locker permits desktop access across lockers](https://learn.microsoft.com/en-us/windows/apps/develop/security/credential-locker). Verify isolation against another process under the same user before advertising support. An isolated broker with its own identity would require a separate installation and access policy.

## Prepare a candidate

1. Use a clean Windows x64 build machine with the MSVC x64 developer shell, the Windows SDK with C++/WinRT, and the repository's pinned Node and pnpm versions. Use a clean checkout at the release commit. Keep employee settings, mail, and credentials off the build machine.
2. Verify the Node executable against the publisher's signed checksums. Obtain the SHA-256 digest of the release signer's DER certificate through an independent trusted channel. Never take either pin from the package under test.
3. Prepare a fresh production dependency tree using the frozen lockfile and the repository's hoisted linker. Use only production dependencies and disable installation scripts. The packager includes the contents of that tree. Review the selected modules and files before signing.
4. Set `$out` to an unused absolute path. Run the following commands at the repository root. The build creates a version directory under `$out`. A failed build leaves the candidate for inspection. Choose a fresh output path for a retry.

```powershell
pnpm install --prod --frozen-lockfile --ignore-scripts
.\native\windows\build.ps1 -Out $out -NodeSha256 $nodePin -PublisherSha256 $publisherPin
```

5. Review `release.h` outside the version directory. Compare the file list with the employee entry point, its relative imports, and the locked production dependencies. Verify that no account data, runtime override, or extra executable is present. The launcher embeds the approved hashes and certificate pin.
6. Have the release signer sign and timestamp `MailMcp.exe` with Authenticode. Set `$root` to the version directory. Run the trusted repository copy of the check script. It checks the signature and pinned signer before invoking the credential-free `--verify` mode. This mode checks the launcher and every payload file without starting Node.
7. Package only the version directory. Record the archive digest in independently authenticated release metadata. Check that digest before extracting. Reject links and unsafe archive paths.

```powershell
.\native\windows\check.ps1 -Root $root -PublisherSha256 $publisherPin
```

## Install in a protected directory

Have an authorized installer place the verified version directory under the system x64 Program Files folder at `MailMcp\<version>`. Ensure only administrators and SYSTEM can write the installation, including its ancestors. Keep each version immutable while in use. The runtime trusts those permissions to prevent replacement between verification and launch. Run the trusted check again there. Employees need no developer tools. Run the launcher as the employee without elevation.

Use the absolute installed path to `MailMcp.exe`. Pass no arguments for MCP. The launcher starts the pinned `node.exe` with `app/src/employee.js`, inherited standard streams, and only `SystemRoot` and `MAIL_MCP_PIPE` in its environment. A local pipe admits the current user. The launcher checks the connecting process ID against the live child before sending one JSON line containing the login and profile.

## Check setup and maintenance

Use a disposable account and the [shared setup procedure](employee-setup.md). Keep traces free of real addresses, secrets, and mail.

1. Run `--setup <base64url-encoded JSON scope>`. Enter the full email address and dedicated POP3/IMAP password in the Windows prompt. Review the discovered account and receipt boundary before saving. Verify the metadata-only MCP call separately. Confirm that the server examines INBOX read-only without fetching messages.
2. Verify rejection of a modified launcher, wrong signer, changed or extra files, linked directories, and another pipe client. Check that integrity failures occur before credential access. Set each of `NODE_OPTIONS`, `NODE_PATH`, `NODE_EXTRA_CA_CERTS`, `MAIL_MCP_CONFIG`, and `MAIL_MCP_PIPE` in the parent separately. Confirm the launcher rejects each override before reading credentials.
3. Run `--repair` to replace the password. Test cancellation, a different account, failed login, access denial, process interruption, and a changed mailbox generation. Verify the old record still works after each failure. The launcher writes the password and profile together in one local Credential Manager item only after successful discovery and child exit. It keeps registrations and delivery state outside this operation.
4. Run `--remove-credential` to preview the account and dedicated item. Decline once and verify that nothing changed. Confirm and repeat. Only `MailMcp/Bizmeka/employee/v1` and its embedded profile are removed. Preserve this item when retaining the profile for reinstallation. Client registrations, delivery history, and installed files require separate maintenance. Check that unrelated credentials and server mail remain intact.

## Run synthetic checks

Run `node --test test/windows-package.test.js`. Compile and run `test/windows-session.cpp` with a C++17 compiler and assertions enabled. The Windows build runs the session test and `test/windows-native.cpp` for the JSON exchange. These tests leave Windows signature validation, the native prompt, DPAPI, pipe transport, and real credential operations for Windows verification.
