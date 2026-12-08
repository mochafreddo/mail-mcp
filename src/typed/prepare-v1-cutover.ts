import {createHash} from 'node:crypto';
import {z} from 'zod';
import {readRuntimeConfig, type RuntimeConfig} from './runtime-config.ts';
import {createStateSchema, uid} from './state-contract.ts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const messageId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:\/~\-]{0,255}$/);
const legacyState = z.strictObject({
  version: z.literal(1), phase: z.literal('READY'), account: z.string(), mailbox: z.literal('INBOX'),
  baselineUTC: z.iso.datetime(), uidValidity: z.string(),
  baselineUid: uid, afterUid: uid, upperUid: uid, pending: z.tuple([]),
  accepted: z.array(z.strictObject({deliveryId: hash, messageId})).max(2000),
});
const requestSchema = z.strictObject({
  snapshot: z.string(), snapshotSha256: hash,
  confirmedAcceptances: z.array(z.strictObject({uid, messageId})).max(2000),
});
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function prepare(raw: unknown, config: RuntimeConfig) {
  const request = requestSchema.parse(raw);
  if (sha256(request.snapshot) !== request.snapshotSha256) throw Error('SOURCE_CHANGED');
  const parsed = legacyState.safeParse(JSON.parse(request.snapshot));
  if (!parsed.success) throw Error('STATE_REJECTED');
  const state = parsed.data;
  if (state.account !== config.accountId || state.uidValidity !== config.expectedUidValidity ||
      state.baselineUid > state.afterUid || state.afterUid > state.upperUid) throw Error('STATE_REJECTED');

  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(state.baselineUTC));
  if (config.statePolicy !== 'resume-only' || config.startBoundary.timeZone !== 'Asia/Seoul' ||
      config.startBoundary.date !== date) throw Error('CONFIG_REJECTED');

  const byLegacyId = new Map<string, {uid: number; messageId: string}>();
  for (const receipt of request.confirmedAcceptances) {
    if (receipt.uid <= state.baselineUid || receipt.uid > state.afterUid) throw Error('ACCEPTANCE_REJECTED');
    const oldId = sha256(JSON.stringify([state.account, state.mailbox, state.uidValidity, receipt.uid]));
    if (byLegacyId.has(oldId)) throw Error('ACCEPTANCE_REJECTED');
    byLegacyId.set(oldId, receipt);
  }
  const accepted = state.accepted.map(entry => {
    const receipt = byLegacyId.get(entry.deliveryId);
    if (!receipt || receipt.messageId !== entry.messageId) throw Error('ACCEPTANCE_REJECTED');
    byLegacyId.delete(entry.deliveryId);
    return {
      deliveryId: sha256(JSON.stringify([state.account, state.uidValidity, receipt.uid])),
      acceptanceRefHash: sha256(entry.messageId),
    };
  });
  if (byLegacyId.size) throw Error('ACCEPTANCE_REJECTED');

  return createStateSchema(config).parse({
    version: 2, account: state.account, mailbox: state.mailbox, startBoundary: config.startBoundary,
    cursor: {uidValidity: state.uidValidity, afterUid: state.afterUid, upperUid: state.upperUid},
    pending: null, delivered: [], accepted,
  });
}

try {
  let text = '';
  let size = 0;
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    size += Buffer.byteLength(chunk);
    if (size > 2 * 1024 * 1024) throw Error('CUTOVER_REJECTED');
    text += chunk;
  }
  const candidate = prepare(JSON.parse(text), readRuntimeConfig());
  process.stdout.write(JSON.stringify(candidate) + '\n');
} catch (failure) {
  const safe = new Set(['CONFIG_REQUIRED', 'CONFIG_REJECTED', 'SOURCE_CHANGED', 'STATE_REJECTED', 'ACCEPTANCE_REJECTED']);
  const error = failure instanceof Error && safe.has(failure.message) ? failure.message : 'CUTOVER_REJECTED';
  process.stdout.write(JSON.stringify({error}) + '\n');
  process.exitCode = 1;
}
