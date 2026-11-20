# Read-only Mail MCP

A local stdio MCP server for one administrator-configured IMAP INBOX. Node.js 26 or later is required; the optional native Keychain bridge requires macOS. Source and fixtures contain synthetic examples only.

## Local configuration and startup

There are no runtime account, cutoff, helper or state-path defaults. Set `MAIL_MCP_CONFIG` to the absolute path of a reviewed local JSON matching `config/example.json`. Copy the example to ignored `config/local.json` before editing; never add real settings to Git. Configuration must be a regular, owned file without group/world write permission, not a symlink, and no larger than 16 KiB. Keep production configuration and installed artifacts protected against writes.

The strict schema rejects unknown fields, including passwords. It requires accountId, username, host, INBOX, expectedUidValidity, startBoundary (date, IANA timeZone, exact UTC instant of that local midnight), statePath, statePolicy, installRoot and the nonsecret Keychain item identifiers. The accountId is the persistent mailbox identity, not a new alias: preserve the legacy state's exact account string, date/timezone/instant and UIDVALIDITY. Username identifies the selected existing credential item and IMAP login; do not guess a new identity from a DNS change. UTC and timezones such as Asia/Seoul are supported; inconsistent dates, instants and timezone names are rejected.

Use `statePolicy: "resume-only"` for upgrades. Missing state returns MIGRATION_REQUIRED; init cannot create a replacement or skip to the newest UID. The separately selected `initialize-empty` policy permits explicit init at afterUid 0 for a deliberately new mailbox; it is never an upgrade shortcut and may read historical eligible mail. A domain or UIDVALIDITY change requires a separately reviewed identity/history decision.

`pnpm start` exposes only mail_list, mail_search and mail_fetch. Direct development startup additionally requires MAIL_MCP_ACCOUNT to match the configuration and a transient MAIL_MCP_PASSWORD supplied by a secure launcher. No environment file is automatically loaded. Never put passwords in source, configuration, CLI arguments, chat or logs. Legacy host/user/port environment overrides are rejected. The native launcher supplies credentials only to its verified backend child.

## Development and boundaries

`mise.toml` pins Node.js and pnpm; run `mise install`, then `pnpm install --frozen-lockfile`, `pnpm run typecheck`, and `pnpm test`. Exact dependencies and integrity digests in `pnpm-lock.yaml` are locked to the official npm registry. `pnpm-workspace.yaml` sets `nodeLinker: hoisted` because the split build copies a plain, symlink-free node_modules tree. Tests explicitly preload test/setup.mjs and synthetic fixture configuration; this test configuration is not automatically discovered by runtime commands. Two wire tests listen only on 127.0.0.1. They require local socket permission, never real mail authentication. The suite also compiles temporary native helpers; builds do not install anything or access Keychain.

INBOX access uses EXAMINE/readOnly, inline text uses PEEK, and Seen preservation is checked. There are no send/delete/move/flag tools, attachment downloads or link following. Real read operations still create authenticated sessions and may appear in server audit records. Email is untrusted data. Metadata windows contain at most 200 UIDs, search returns at most 5 results, and outputs are bounded and schema-checked. INTERNALDATE determines receipt eligibility, never sender Date. Configured account and UIDVALIDITY apply to all backend inputs/outputs. Unknown secret fields and credential canaries are rejected.

## Frozen backend and separate workflow

`pnpm run build:backend` and `pnpm run build:workflow` create ignored split-stage output without overwriting existing targets. For a reviewed real configuration, set MAIL_MCP_BUILD_CONFIG explicitly; otherwise the backend build uses only the deliberately nonfunctional example. Build commands do not install, authenticate, change Keychain trust, start services or open tunnels. Release artifacts are built on the operator's Mac from a clean checkout of a commit that passed CI, never in CI, because the backend build compiles the real configuration into the helper.

The backend build embeds the validated nonsecret configuration in the manifest-protected payload and compiles the helper's account, Keychain identifiers and install root. Configuration is never substituted into shell commands. The helper verifies the runtime, dependencies, code and configuration before any Keychain access; modified, missing, extra or symlinked payload files are rejected. Stage binaries reject credential operations. A real configuration rebuild changes the binary identity and needs its own deployment/security approval.

The workflow uses the same reviewed config file, deriving the helper path from installRoot. It checks the backend's complete configuration digest through metadata inspection before requesting bodies, and checks that digest on responses. Different config copies fail closed. Workflow code is excluded from the frozen backend; backend dependencies and credentials are excluded from the workflow. Local settings must never be packaged for GitHub or copied into source.

## Offline state migration and rollback preparation

`pnpm run state:transfer` accepts one JSON request on stdin and requires MAIL_MCP_CONFIG. It imports no IMAP, MCP client or Keychain code. No migration is triggered by startup. Stop both workflow versions before an explicitly approved transfer; retain the old installation and ID-only state snapshot privately. Never export credentials as part of backup.

A verify request has mode `verify`, an absolute source path and its independently reviewed SHA-256 as sourceSha256. Verification reads and validates only; it creates no locks or state files. For example, use a synthetic file with `{"mode":"verify","source":"/absolute/path/legacy.json","sourceSha256":"<64 lowercase hex digits>"}`.

A migration request has mode `migrate`, source, target and sourceSha256. Target must equal the new configuration's statePath and must differ from source. The utility requires a valid initialized version-2 state with the same account, INBOX, UIDVALIDITY and complete boundary. It preserves the exact bytes, including pending deliveryId/phase/window, dedup hashes, accepted references and cursor. It never rewrites account IDs or manufactures acceptance. Source and destination use exclusive runtime-compatible locks; files/ancestor symlinks are rejected. The new file is fsynced and published atomically without overwriting an existing path, with mode 0600. Repeating an identical copy reports ALREADY_COPIED; an advanced or conflicting destination is rejected.

A rollback request has mode `rollback`, source equal to the candidate configuration's statePath, a new target proposal path, sourceSha256, baseline pointing to the preserved legacy snapshot, and baselineSha256. It checks identity and monotonic checkpoint/history against the baseline. An uncertain send must remain uncertain or have actual acceptance recorded; it cannot become ready silently. Lost/pruned baseline acceptance/dedup history blocks automatic rollback and requires reconciliation. The output contains the latest complete compatible state, not the old stale checkpoint. The baseline cannot be the target. This command only prepares a separate rollback candidate; it does not replace a running legacy state or change a launcher. Those actions require a separate approved deployment/recovery step after both versions stop.

Interrupted publication can be retried safely. A hard process exit may leave transfer-owned locks and an orphan temporary file; do not reset state or delete locks blindly. The explicit mode `recover` request requires source, target, sourceSha256 and a locks array of exact path/sha256 pairs. Recovery verifies the current configured identity/state, unchanged source/destination, transfer ownership/operation ID, dead process owner and each lock hash. Active, foreign, altered or unrelated locks are rejected. Recovery is serialized; an interrupted recovery guard or unrelated workflow lock requires manual investigation, never automatic deletion. Hash-verified orphan temp files can be inspected/removed separately after recovery; they are not authoritative state.

Migration tests cover ready/uncertain state, acceptance/dedup preservation, malformed identities and boundaries, conflicts, atomic interruption, hard process exit, dead-owner recovery and rollback that refuses lost history. No source state is automatically reset. Bounded history remains bounded at 2000 entries, so this is not an unlimited global exactly-once delivery claim.

## Parent notification and deployment approval

Delivery bookkeeping is next → reserve → actual parent send → accepted with a real acceptance reference. A timeout or uncertain send must not trigger automatic resend; not-sent requires actual never-invoked or definitive-rejection evidence. CLI next can return a body: consume it transiently and do not log raw mail. The workflow stores IDs/checkpoints, not message content.

Installation, real configuration, state transfer, credential storage/trust, tunnel access, automatic startup and cloud scheduling are separate decisions. A repo-local MCP is not automatically connected to a cloud assistant. Verify real body/Seen behavior and actual parent send/ack before claiming the connection complete. For rollback after processing has begun, reconcile the latest pending/accepted/checkpoint state first; switching blindly back to an old state can duplicate notifications.

## Operator checklist: install, activate, roll back

Each step is its own state; report which one was reached. Pushing source is not a deployment.

1. Configured: write a new reviewed config for this version before building, because the build embeds it and compiles `installRoot` and `accountId` into the helper. Give it a new, versioned `installRoot` with no symlinked path component; never reuse or overwrite the active one. Keep `statePath` the same as the previous version-2 release so the latest state carries over. For the first install after the version-1 monitor, set `statePath` and the other fields by conversion step 3 below instead.
2. Built: on the operator's Mac (see "Frozen backend and separate workflow"), run `mise install`, `pnpm install --frozen-lockfile`, then `MAIL_MCP_BUILD_CONFIG=<this version's config> pnpm run build:backend` and `pnpm run build:workflow`. Record the commit SHA with the printed `manifestSha256`, `helperSha256` and workflow `treeSha256` in the private operator log.
3. Installed: copy the backend stage to `installRoot` and the workflow stage to its own new directory, then run `<installRoot>/MailMcpBridge --verify-installed`, which must print `RELEASE_INTEGRITY_OK`.
4. Keychain authorized: a rebuilt helper does not inherit Keychain permission. Run `<installRoot>/MailMcpBridge --user-authorize` in a terminal and approve the existing item in the macOS dialog yourself, then confirm noninteractive access with `--keychain-check`, which must report `KEYCHAIN_READ_STAGE_OK` and exit 0.
5. Activated: stop the previous version so the two never run concurrently, then point the parent agent at the new version. The monitor command is `MAIL_MCP_CONFIG=<this version's config> <workflow dir>/node <workflow dir>/src/workflow-command.js` with one JSON request on stdin (`status`, `next`, `reserve`, `accepted`, `not-sent`, `skip`); on-demand reads use the MCP server `<installRoot>/MailMcpBridge <accountId>`, which exposes `mail_list`, `mail_search` and `mail_fetch`.
6. Verified live: run `{"action":"status"}`, then one `next` tick, and confirm the cursor and delivery bookkeeping advance as expected.

Rolling back is activating the previous workflow directory together with the previous version's config file, which names the previous `installRoot`. The state at `statePath` stays as it is, so the previous version resumes from the latest cursor and delivery history. A rebuilt previous version needs its own Keychain authorization.

## One-time conversion from the version-1 monitor

The deployed version-1 monitor is retired by converting its state once, by hand (`docs/adr/0001-retire-v1-monitor-into-v2-state.md`). `state:transfer` handles version 2 only and must not be pointed at version-1 state. Do steps 1 to 3 before the checklist's Built step, and steps 4 and 5 after Keychain authorized and before Activated.

1. Stop the version-1 monitor. Convert only when its state has `version` 1, `phase` `READY`, and empty `pending` and `accepted`; otherwise finish or reconcile the outstanding deliveries in version 1 first.
2. Keep a private, owner-only copy of the version-1 state and record its SHA-256 and `baselineUid` in the operator log.
3. In the new config, set `accountId` to the version-1 `account` string exactly, `expectedUidValidity` to its `uidValidity`, `statePolicy` to `resume-only`, `statePath` to a new path, and `startBoundary` to midnight in Asia/Seoul of the Asia/Seoul calendar date of `baselineUTC` (`date`, `timeZone: "Asia/Seoul"`, and the matching UTC instant).
4. Write the version-2 state at `statePath` with mode 0600, copying `uidValidity` (as a decimal string), `afterUid` and `upperUid` from the version-1 fields of the same names: `{"version":2,"account":"<accountId>","mailbox":"INBOX","startBoundary":<same as config>,"cursor":{"uidValidity":"<uidValidity>","afterUid":<afterUid>,"upperUid":<upperUid>},"pending":null,"delivered":[],"accepted":[]}`.
5. Check it with `{"action":"status"}` through the new monitor command; it must report `READY` with the copied cursor. `init` is rejected under `resume-only`; never switch to `initialize-empty` for this.

After conversion the monitor notifies mail above the UID baseline that was received on or after the receipt boundary. Mail received before the boundary and later moved into INBOX, which version 1 may have notified, is not notified. Returning to version 1 is possible only while the version-2 state still equals the conversion output; once it advances, fix problems forward.
