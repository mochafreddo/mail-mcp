# Build and verify the macOS employee package

Follow the [employee setup contract](employee-setup.md). Treat the package as a release candidate until the signed-device checks below pass. The synthetic tests do not establish Keychain isolation, notarization, or provider compatibility.

## Build on a release Mac

1. Use a clean, reviewed checkout with the frozen production dependency tree and Xcode command line tools. Use the official standalone Node 26 runtime for the target architecture. Verify its archive against the publisher's signed checksums before extraction. Record the extracted executable's SHA-256 as `NODE_SHA256` before packaging.
2. Obtain the release Team ID independently of the download. Use the team's Developer ID Application and Installer signing identities. Provide a Developer ID profile for `com.mochafreddo.mail-mcp.employee` with the Team ID as the application prefix. Reserve the matching Keychain group exclusively for this launcher. See [Apple's provisioning rules](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles#Entitlements-on-macOS).
3. Run the synthetic checks and build in a fresh output directory outside the checkout. Pass public identity names or fingerprints only. Keep signing keys in the signing service or Keychain.

```sh
node --test test/macos.test.js
node native/macos/package.mjs "$OUT" "$NODE_SHA256" "$TEAM_ID" "$PROFILE_PATH" "$APPLICATION_IDENTITY" "$INSTALLER_IDENTITY" "$RELEASE_NOTES"
```

4. Stop if the build fails, even if a `.pkg` exists. The build stages the package privately and expands it with `pkgutil --expand-full` without installing it. Before placing the package and `manifest.json` in `$OUT`, it checks the version and destination `/Library/MailMCP/<version>` and compares payload file paths and SHA-256 digests with the staged files. This comparison excludes nested empty directories and installer scripts.
5. Inspect the staged app under `$OUT/payload`. Check the signed runtime and the app's entitlements. Only the launcher should have the dedicated Keychain group. Confirm that the shared `buildEmployee` payload contains no mailbox data or account configuration.
6. Review the generated `manifest.json` against the signed payload and the supplied release notes. Publish its SHA-256 through the independent channel with the package digest.
7. Notarize the signed package and staple the ticket. Publish the SHA-256 of the final package through an authenticated channel independent of its download. Keep the approved version, architecture and Team ID with that digest. Never accept a digest supplied only alongside a download.

## Verify before installation

Use a trusted copy of the verification script. Keep the package in a private directory. Use its absolute path and the independently approved Team ID and digest.

```sh
native/macos/verify-package.sh "$PACKAGE" "$TEAM_ID" "$PACKAGE_SHA256"
```

Stop on any failure. After `PACKAGE_VERIFIED`, install those same bytes with macOS Installer and administrator consent. Use a signed package for each architecture. Keep the previous working version installed until activation succeeds. Do not replace files in a running version.

## Check a signed release on a clean Mac

Use a disposable test account and a recording IMAP fixture or an approved test mailbox. Run the launcher as the signed-in user. The command path is `/Library/MailMCP/<version>/MailMCP.app/Contents/MacOS/MailMCP`. Keep the installation root-owned and read-only to users. Register the launcher with no arguments. Never register Node directly.

1. Check that altered package bytes and an unexpected publisher fail verification. On a disposable installation, change a script or the runtime. Check that the launcher refuses it before Keychain access. Repeat with `NODE_OPTIONS`, `MAIL_MCP_ACCOUNT`, and an extra command argument. Restore the verified package.
2. Pass `--setup <scope>` with the chosen receipt boundary encoded as unpadded base64url JSON. For all history, encode `{"date":null,"timeZone":"UTC","utc":null}`. For a fixed date, use the resolved date, time zone and UTC instant. Enter the address and dedicated password only in the native dialog. Confirm the displayed account and scope after discovery. Cancel and interrupt setup before saving, then retry. Verify that repeat setup cannot overwrite the item.
3. Check that an unrelated app cannot read the item in the [data protection Keychain](https://developer.apple.com/documentation/security/ksecusedataprotectionkeychain). Test a denied read and verify that the launcher refuses to start. Check the installed server through the selected client's metadata-only `mail_status` call. Expect `INBOX_READY` without any message or flag fetch. Use only fixed status codes in evidence.
4. Run `--repair` with a wrong password, cancel, interrupt, and retry with a correct password. Confirm the original account, UIDVALIDITY and boundary survive. Check that a changed mailbox generation blocks replacement. Repeat `mail_status`. Leave delivery state and client registrations intact.
5. For complete removal, preview the separate file and registration changes first. Run `--remove-credential` before uninstalling the launcher. Cancel once, confirm once, then repeat. Check that only the dedicated item disappears. For retained settings, keep the item because it also stores the profile. Remove client access separately. Never delete shared credentials or server mail.

If activation fails, restore the previous verified command in the client and repeat the metadata check. Record installation, activation, and first successful use separately.
