# Read-only Mail MCP

[비즈메카 EZ 연결 안내](docs/start-ko.md) · [Agent setup and compatibility](docs/agent-setup.md)

A local stdio MCP server that reads one Bizmeka EZ INBOX without changing it. Source and fixtures contain synthetic examples only.

## Install for one mailbox

**Approved version: none yet.** Setup from source works on macOS in tests with synthetic mail, but nobody has used it with a real mailbox. Once the maintainer has, this section names one tag and its full commit SHA. Install only that commit.

Give an agent this repository's address and ask it to connect your mail. The agent follows [agent setup](docs/agent-setup.md) and runs `setup.sh`, which needs no administrator rights, compiler or existing Node.js. You choose the apps, the start date and whether this device keeps your password, and you type the password only into a system dialog. Read the [protection limit](docs/employee-setup.md#protection-limit) before you connect. Windows support is [planned](https://github.com/mochafreddo/mail-mcp/issues/12).

The rest of this page describes the operator build, which one administrator configures for their own mailbox. It requires Node.js 26 or later, and its native Keychain bridge requires macOS.

## Local configuration and startup

There are no runtime account, cutoff, helper or state-path defaults. Set `MAIL_MCP_CONFIG` to the absolute path of a reviewed local JSON matching `config/example.json`. Copy the example to ignored `config/local.json` before editing; never add real settings to Git. Configuration must be a regular, owned file without group/world write permission, not a symlink, and no larger than 16 KiB. Keep production configuration and installed artifacts protected against writes.

The strict schema rejects unknown fields, including passwords. It requires accountId, username, host, INBOX, expectedUidValidity, startBoundary (date, IANA timeZone, exact UTC instant of that local midnight), statePath, statePolicy, installRoot and the nonsecret Keychain item identifiers. The accountId is the persistent mailbox identity, not a new alias: preserve the legacy state's exact account string, date/timezone/instant and UIDVALIDITY. Username identifies the selected existing credential item and IMAP login; do not guess a new identity from a DNS change. UTC and timezones such as Asia/Seoul are supported; inconsistent dates, instants and timezone names are rejected.

Use `statePolicy: "resume-only"` for upgrades. Missing state returns `MIGRATION_REQUIRED`. For a new mailbox with `initialize-empty`, [enable notifications through the parent agent](docs/notifications.md) to start at the current INBOX frontier. Reserve explicit `init` at `afterUid: 0` for deliberate historical catch-up. A domain or UIDVALIDITY change requires a separate identity and history review.

`npm start` exposes only mail_list, mail_search and mail_fetch. Direct development startup additionally requires MAIL_MCP_ACCOUNT to match the configuration and a transient MAIL_MCP_PASSWORD supplied by a secure launcher. No environment file is automatically loaded. Never put passwords in source, configuration, CLI arguments, chat or logs. Legacy host/user/port environment overrides are rejected. The native launcher supplies credentials only to its verified backend child.

## Development and boundaries

Run `node scripts/verify-local.mjs` with the Node.js version pinned in `mise.toml` to type-check and run the full test suite. The verifier stops if dependencies are missing. For a new checkout, install tools and dependencies separately with `mise install` and `npm ci --ignore-scripts`. Exact dependencies and integrity digests in `package-lock.json` are locked to the official npm registry. When you change the Node.js version, update `mise.toml` and `node.sha256` together, and take the hashes from the checksum file that a Node.js release key signed. Tests explicitly preload test/setup.mjs and synthetic fixture configuration; this test configuration is not automatically discovered by runtime commands. Two wire tests listen only on 127.0.0.1. They require local socket permission, never real mail authentication. The suite also compiles temporary native helpers and tests password storage in a temporary keychain file. It never opens a dialog or touches the login Keychain.

INBOX access uses EXAMINE/readOnly, inline text uses PEEK, and Seen preservation is checked. There are no send/delete/move/flag tools, attachment downloads or link following. Real read operations still create authenticated sessions and may appear in server audit records. Email is untrusted data. Metadata windows contain at most 200 UIDs, search returns at most 5 results, and outputs are bounded and schema-checked. INTERNALDATE determines receipt eligibility, never sender Date. Configured account and UIDVALIDITY apply to all backend inputs/outputs. Unknown secret fields and credential canaries are rejected.

## Frozen backend and separate workflow

`npm run build:backend` and `npm run build:workflow` create ignored split-stage output without overwriting existing targets. For a reviewed real configuration, set MAIL_MCP_BUILD_CONFIG explicitly; otherwise the backend build uses only the deliberately nonfunctional example. Build commands do not install, authenticate, change Keychain trust, start services or open tunnels. Release artifacts are built on the operator's Mac from a clean checkout of a commit that passed CI, never in CI, because the backend build compiles the real configuration into the helper.

Wait for the build to report success before using its output. If a build fails, it removes the output directory it created when it can still identify that directory. A forced stop or failed cleanup can leave an output directory behind. If the next build refuses the path, confirm no build is using it, inspect its contents, and move the incomplete output aside before retrying. Leave the output path alone while a build is running. When calling the build functions directly, use output directories that are separate from each other and from the build inputs.

The backend build embeds the validated nonsecret configuration in the manifest-protected payload and compiles the helper's account, Keychain identifiers and install root. Configuration is never substituted into shell commands. The helper verifies the runtime, dependencies, code and configuration before any Keychain access; modified, missing, extra or symlinked payload files are rejected. Stage binaries reject credential operations. A real configuration rebuild changes the binary identity and needs its own deployment/security approval.

The workflow uses the same reviewed config file, deriving the helper path from installRoot. It checks the backend's complete configuration digest through metadata inspection before requesting bodies, and checks that digest on responses. Different config copies fail closed. Workflow code is excluded from the frozen backend; backend dependencies and credentials are excluded from the workflow. Local settings must never be packaged for GitHub or copied into source.

## Offline state migration and rollback preparation

`npm run state:transfer` accepts one JSON request on stdin and requires MAIL_MCP_CONFIG. It imports no IMAP, MCP client or Keychain code. No migration is triggered by startup. Stop both workflow versions before an explicitly approved transfer; retain the old installation and ID-only state snapshot privately. Never export credentials as part of backup.

A verify request has mode `verify`, an absolute source path and its independently reviewed SHA-256 as sourceSha256. Verification reads and validates only; it creates no locks or state files. For example, use a synthetic file with `{"mode":"verify","source":"/absolute/path/legacy.json","sourceSha256":"<64 lowercase hex digits>"}`.

A migration request has mode `migrate`, source, target and sourceSha256. Target must equal the new configuration's statePath and must differ from source. The utility requires a valid initialized version-2 state with the same account, INBOX, UIDVALIDITY and complete boundary. It preserves the exact bytes, including pending deliveryId/phase/window, dedup hashes, accepted references and cursor. It never rewrites account IDs or manufactures acceptance. Source and destination use exclusive runtime-compatible locks; files/ancestor symlinks are rejected. The new file is fsynced and published atomically without overwriting an existing path, with mode 0600. Repeating an identical copy reports ALREADY_COPIED; an advanced or conflicting destination is rejected.

A rollback request has mode `rollback`, source equal to the candidate configuration's statePath, a new target proposal path, sourceSha256, baseline pointing to the preserved legacy snapshot, and baselineSha256. It checks identity and monotonic checkpoint/history against the baseline. An uncertain send must remain uncertain or have actual acceptance recorded; it cannot become ready silently. Lost/pruned baseline acceptance/dedup history blocks automatic rollback and requires reconciliation. The output contains the latest complete compatible state, not the old stale checkpoint. The baseline cannot be the target. This command only prepares a separate rollback candidate; it does not replace a running legacy state or change a launcher. Those actions require a separate approved deployment/recovery step after both versions stop.

Interrupted publication can be retried safely. A hard process exit may leave transfer-owned locks and an orphan temporary file; do not reset state or delete locks blindly. The explicit mode `recover` request requires source, target, sourceSha256 and a locks array of exact path/sha256 pairs. Recovery verifies the current configured identity/state, unchanged source/destination, transfer ownership/operation ID, dead process owner and each lock hash. Active, foreign, altered or unrelated locks are rejected. Recovery is serialized; an interrupted recovery guard or unrelated workflow lock requires manual investigation, never automatic deletion. Hash-verified orphan temp files can be inspected/removed separately after recovery; they are not authoritative state.

Migration tests cover ready/uncertain state, acceptance/dedup preservation, malformed identities and boundaries, conflicts, atomic interruption, hard process exit, dead-owner recovery and rollback that refuses lost history. No source state is automatically reset. Bounded history remains bounded at 2000 entries, so this is not an unlimited global exactly-once delivery claim.

## Parent notification and deployment approval

Delivery bookkeeping is next → reserve → actual parent send → accepted with a real acceptance reference. A timeout or uncertain send must not trigger automatic resend; not-sent requires actual never-invoked or definitive-rejection evidence. CLI next can return a body: consume it transiently and do not log raw mail. The workflow stores IDs/checkpoints, not message content.

Pass `--monitor-evidence` to the workflow command to receive one `mailbox-workflow` JSON record on stderr. Stdout remains the workflow response. The record contains the action, UTC start time, elapsed milliseconds, invocation attempts, and a fixed status or error and stage. For a mailbox continuity failure it also provides available saved UID bounds, the interpreted UIDNEXT, generation-match flags, comparable EXAMINE fields and the authentication command count. A null response field means that observation is unavailable. EXAMINE observation and mailbox interpretation share ImapFlow's wire parser.

The workflow build includes an identity record with the version and a SHA-256 over the workflow payload file fingerprints before adding that record. The source SHA is available when the copied workflow source matches the Git commit pinned at build start. Use the operator checklist's full workflow tree hash and actual executing path to verify activation. Build and activate the backend and workflow together for this upgrade so the backend can validate the full saved upper UID on pending reads.

Use the scheduler's execution record for the last success, consecutive failures and incident transitions. Pause scheduled catch-up on a mailbox continuity failure and keep it paused until the operator approves resumption. A later UIDNEXT increase can conceal reuse below the saved cursor. After resumption, a successful `CAUGHT_UP` can close the catch-up outage. Track processing of the first newly eligible message separately through the parent's skip or accepted result. Key incident and recovery notifications by transition in the scheduler. Count a notification as delivered once only when the receiver's idempotency or acceptance evidence supports it.

Installation, real configuration, state transfer, credential storage/trust, tunnel access, automatic startup and cloud scheduling are separate decisions. A repo-local MCP is not automatically connected to a cloud assistant. Verify real body/Seen behavior and actual parent send/ack before claiming the connection complete. For rollback after processing has begun, reconcile the latest pending/accepted/checkpoint state first; switching blindly back to an old state can duplicate notifications.

## Operator checklist: install, activate, roll back

Each step is its own state; report which one was reached. Pushing source is not a deployment.

1. Configured: write a new reviewed config for this version before building, because the build embeds it and compiles `installRoot` and `accountId` into the helper. Give it a new, versioned `installRoot` with no symlinked path component; never reuse or overwrite the active one. Keep `statePath` the same as the previous version-2 release so the latest state carries over. For the first install after the version-1 monitor, set `statePath` and the other fields by conversion step 3 below instead.
2. Built: on the operator's Mac (see "Frozen backend and separate workflow"), run `mise install`, `npm ci --ignore-scripts`, then `MAIL_MCP_BUILD_CONFIG=<this version's config> npm run build:backend` and `npm run build:workflow`. Record the commit SHA with the printed `manifestSha256`, `helperSha256` and workflow `treeSha256` in the private operator log.
3. Installed: copy the backend stage to `installRoot` and the workflow stage to its own new directory, then run `<installRoot>/MailMcpBridge --verify-installed`, which must print `RELEASE_INTEGRITY_OK`.
4. Keychain authorized: a rebuilt helper does not inherit Keychain permission. Run `<installRoot>/MailMcpBridge --user-authorize` in a terminal and approve the existing item in the macOS dialog yourself, then confirm noninteractive access with `--keychain-check`, which must report `KEYCHAIN_READ_STAGE_OK` and exit 0.
5. Activated: stop the previous version so the two never run concurrently, then point the parent agent at the new version. The monitor command is `MAIL_MCP_CONFIG=<this version's config> <workflow dir>/node <workflow dir>/src/workflow-command.js --monitor-evidence` with one JSON request on stdin (`status`, `next`, `reserve`, `accepted`, `not-sent`, `skip`). Collect the stderr evidence and keep stdout out of logs. On-demand reads use the MCP server `<installRoot>/MailMcpBridge <accountId>`, which exposes `mail_list`, `mail_search` and `mail_fetch`.
6. Verified live: for a version-1 conversion, follow the post-activation smoke check below. For a version-2 upgrade, run `{"action":"status"}`, then one `next` tick, and confirm the cursor and delivery bookkeeping advance as expected.

To roll back to a previous version-2 release, activate its workflow directory and config file, which names its `installRoot`. The previous release resumes from the latest cursor and delivery history at `statePath`. A rebuilt previous release needs its own Keychain authorization. For a return to version 1, follow the hash check below.

If the monitor reports UIDNEXT at or below the saved cursor, or a UIDVALIDITY change, follow the [mailbox continuity recovery procedure](docs/mailbox-continuity-recovery.md).

## One-time conversion from the version-1 monitor

The deployed version-1 monitor is retired by converting its state once, by hand ([ADR 0001](docs/adr/0001-retire-v1-monitor-into-v2-state.md)). Use a version-2 installation built with the [fix for messages without a text body](https://github.com/mochafreddo/mail-mcp/issues/4) and update the parent agent to the version-2 workflow protocol before converting or activating. Get separate approval for the live conversion and activation. The `state:transfer` utility accepts only version-2 state.

### Behavior changes

- The version-1 monitor followed UIDs only. Its on-demand adapter read the latest five messages regardless of receipt date. Version 2 applies the receipt boundary to both the monitor and on-demand listing, search and fetch, in addition to the applicable UID cursor or window. For this conversion the boundary is Asia/Seoul midnight on the local baseline date. Mail received before that instant stays outside the boundary even if it is later moved into INBOX and given a higher UID.
- Version 1 used `mailparser` and returned up to 8,000 characters of text without an attachment list. Version 2 returns up to 10,000 characters, includes attachment metadata, and converts HTML to plain text with `html-to-text`. If there is no usable text part, `MESSAGE_READY` can carry `text: null` and `bodyUnavailable: "NO_TEXT_BODY"` with the available metadata.
- Version 2 returns `MESSAGE_READY` with a `deliveryId` computed as the SHA-256 of the JSON array `[account, uidValidity, uid]`, where `uidValidity` is a decimal string. The parent reserves that ID before sending, then calls `accepted` with the same ID and the actual `acceptanceRef`.
- The duplicate key hashes the Message-ID, message date, size and sender together when there is a valid Message-ID. A message whose Message-ID or sender was shortened has no duplicate key, so it can be offered again but is never skipped as a duplicate. The converted state starts with an empty `delivered` history. If a matching message first recorded by version 1 returns under a new UID and is within the receipt boundary, version 2 can offer it for notification again.

### Prepare and verify the converted state

Do steps 1 to 3 before the checklist's Built step, then do steps 4 and 5 after Keychain authorization and before activation.

1. Stop the version-1 monitor and wait for in-flight work to finish. Convert only when its state has `version` 1, `phase` `READY`, and empty `pending`. If it has outstanding deliveries, finish or reconcile them in version 1, then stop it again. Carry forward confirmed `accepted` records under [ADR 0003](docs/adr/0003-preserve-v1-acceptances-during-the-monitor-cutover.md).
2. Take a private, owner-only snapshot of the stopped version-1 state. Record the snapshot's SHA-256 and `baselineUid` in the private operator log.
3. Set `accountId` to the snapshot's exact `account` string, `expectedUidValidity` to its `uidValidity` as a decimal string, `statePolicy` to `resume-only`, and `statePath` to a new path. Set `startBoundary.date` to the Asia/Seoul calendar date of `baselineUTC`, `timeZone` to `Asia/Seoul`, and `utc` to the exact UTC instant of that local midnight in ISO format with `.000Z`. The build and runtime validate that the configured instant is exactly local midnight.
4. Prepare a candidate from the final stopped snapshot. Under the v1 state lock, verify that the live file still matches the snapshot hash. Copy `uidValidity`, `afterUid`, and `upperUid` exactly. Use the configured account and receipt boundary, `pending: null`, and `delivered: []`.

   For each v1 `accepted` entry, verify its `messageId` as the provider's original acceptance reference. Match its legacy delivery ID against the SHA-256 of `JSON.stringify([account, 'INBOX', uidValidity, uid])` for UIDs after `baselineUid` through `afterUid`. Require exactly one distinct UID for each entry and distinct v2 delivery IDs. Keep all accepted entries in their original order. Use the v2 delivery ID defined above and set `acceptanceRefHash` to the SHA-256 of the exact original reference string. Stop on a missing or ambiguous match, duplicate ID, or unconfirmed reference. Keep the original references in the owner-only snapshot.

   Put the reviewed UID and original provider reference pairs in a private JSON file containing one array of objects with `uid` and `messageId` fields. Use an empty array if there are no acceptances. Run the offline preparation command from the repository root. The command verifies the snapshot SHA-256, identity, boundary, and the exact correspondence between the supplied pairs and the v1 acceptance collection. It emits one v2 candidate on stdout and uses the config only for validation. Set `snapshot_sha` to the independently recorded digest from step 2 and use a fresh candidate path in an owner-only directory.

   ```sh
   (
     umask 077
     set -o pipefail
     set -o noclobber
     jq -n --rawfile snapshot "$v1_snapshot" --arg snapshotSha256 "$snapshot_sha" \
       --slurpfile receipts "$verified_receipts" \
       'if ($receipts | length) == 1 then
          {snapshot: $snapshot, snapshotSha256: $snapshotSha256, confirmedAcceptances: $receipts[0]}
        else error("expected one receipt array") end' |
       MAIL_MCP_CONFIG="$v2_config" node src/typed/prepare-v1-cutover.ts > "$candidate"
   )
   ```

   Use the candidate only if the command exits zero. Keep the snapshot, receipt pairs, and candidate out of logs.

5. Before activation, compare the complete candidate with the reviewed snapshot and configuration. Verify version, account, INBOX, receipt boundary, the full cursor, empty pending state, and the full ordered acceptance collection, including both hashes in every entry. Under the approved cutover, recheck the snapshot hash under the v1 state lock and use [v2 state transfer](#offline-state-migration-and-rollback-preparation) with the reviewed candidate as the source to publish it atomically at the new `statePath`. Verify that the published state is a regular, user-owned file with mode `0600` and record its SHA-256 privately. Use `resume-only` and run the v2 `status` request. Require `READY` and the exact copied cursor. The `status` response checks the runtime's state contract and cursor. Compare the acceptance collection in the file separately.

### Smoke check after activation

Keep routine monitor work paused. Immediately after activation, call `status` and require `READY`. Compare `status.cursor` to the snapshot field by field. The `uidValidity` in the response is a decimal string, and `afterUid` and `upperUid` must match the snapshot's numbers exactly. If any field differs, stop before calling `next`.

Call `next` until it returns `CAUGHT_UP` or `MESSAGE_READY` with `body.uid` greater than the snapshot's `afterUid`. Call again on `CONTINUE_REQUIRED`. This is a smoke check of the copied cursor and workflow response. The check can change the version-2 state, so keep the original conversion hash. A `MESSAGE_READY` delivery is available for the parent to handle when routine work resumes.

If `next` repeatedly returns `NOT_FOUND` or `OUTSIDE_START_BOUNDARY`, call `status`. Confirm that `pending.phase` is `ready` and that the delivery should be skipped, then explicitly submit `{"action":"skip","deliveryId":"<pending.deliveryId>"}` with the ID from that response. Expect `SKIPPED` and resume `next`. An uncertain delivery requires reconciliation before it can proceed.

### Returning to version 1

Stop the version-2 monitor and the parent agent, and wait for all in-flight work to finish. Compute the SHA-256 of the file at the version-2 config's `statePath` and compare it to the conversion hash in the operator log. Return to version 1 only if the hashes match. If the hash changed, fix forward using the current version-2 state, even if no send is known to have occurred.
