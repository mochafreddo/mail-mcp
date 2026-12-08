import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/runtime-config.json', import.meta.url)));
const boundary = {date: '2026-01-01', timeZone: 'Asia/Seoul', utc: '2025-12-31T15:00:00.000Z'};
const legacy = {
  version: 1, phase: 'READY', account: 'primary', mailbox: 'INBOX',
  baselineUTC: '2025-12-31T15:18:00.000Z', uidValidity: '777',
  baselineUid: 1, afterUid: 4, upperUid: 7, pending: [],
  accepted: [
    {deliveryId: 'd46afd9e4d26fb2f1f27abf62f43f2f86483e65d28582e1407e5bdf443a5a762', messageId: 'fixture-ref-2'},
    {deliveryId: 'a8bae1c0dfbb8d6e46ca00d297dc73b98fcb8f96f395213a2cc29f7e500d3b02', messageId: 'fixture-ref-4'},
  ],
};
const confirmations = [{uid: 4, messageId: 'fixture-ref-4'}, {uid: 2, messageId: 'fixture-ref-2'}];

function request(source = legacy, confirmedAcceptances = confirmations) {
  const snapshot = JSON.stringify(source) + '\n';
  return {snapshot, snapshotSha256: createHash('sha256').update(snapshot).digest('hex'), confirmedAcceptances};
}

async function fixture(run) {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'mail-mcp-cutover-'));
  const configPath = path.join(dir, 'config.json');
  const statePath = path.join(dir, 'candidate.json');
  const config = {...fixtures, statePath, statePolicy: 'resume-only', startBoundary: boundary};
  const invoke = (script, input) => spawnSync(process.execPath, [script], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 5000,
    env: {PATH: '/usr/bin:/bin', MAIL_MCP_CONFIG: configPath},
  });
  const configure = (patch = {}) => writeFile(configPath, JSON.stringify({...config, ...patch}), {mode: 0o600});
  try {
    await configure();
    await run({dir, statePath, invoke, configure});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

test('prepare cutover maps confirmed acceptances in legacy order and the result is READY in v2', () => fixture(async ({dir, statePath, invoke}) => {
  const first = invoke('src/typed/prepare-v1-cutover.ts', request());
  assert.equal(first.status, 0, first.stderr || first.stdout);
  assert.doesNotMatch(first.stdout, /fixture-ref/);
  assert.deepEqual(JSON.parse(first.stdout), {
    version: 2, account: 'primary', mailbox: 'INBOX', startBoundary: boundary,
    cursor: {uidValidity: '777', afterUid: 4, upperUid: 7},
    pending: null, delivered: [],
    accepted: [
      {deliveryId: 'd9fe906397294cab0656ec2f4a0d5859616809be6862ef69943d16ab1e2a3b9e',
        acceptanceRefHash: '8fb2019546185b0915e2320116e1060c03f24b1e8badd112becfac12247b3969'},
      {deliveryId: '6417dcacbc8f9779d7a768f4c562493525f28aec2377b1c501dc2731c982cf84',
        acceptanceRefHash: '2a8245dd10ee9df4388a42a24274b11f738616cc67d370d32246916880f14381'},
    ],
  });
  await assert.rejects(readFile(statePath), {code: 'ENOENT'});
  assert.equal(invoke('src/typed/prepare-v1-cutover.ts', request()).stdout, first.stdout);
  const source = path.join(dir, 'prepared.json');
  await writeFile(source, first.stdout, {mode: 0o600});
  const transfer = invoke('src/state-transfer.js', {
    mode: 'migrate', source, sourceSha256: createHash('sha256').update(first.stdout).digest('hex'),
    target: statePath,
  });
  assert.equal(transfer.status, 0, transfer.stderr || transfer.stdout);
  assert.equal(JSON.parse(transfer.stdout).status, 'COPIED');
  assert.equal(await readFile(statePath, 'utf8'), first.stdout);
  const status = invoke('src/workflow-command.js', {action: 'status'});
  assert.equal(status.status, 0, status.stderr || status.stdout);
  assert.equal(JSON.parse(status.stdout).status, 'READY');
  assert.deepEqual(JSON.parse(status.stdout).cursor, {uidValidity: '777', afterUid: 4, upperUid: 7});
}));

test('prepare cutover fails closed on changed, outstanding, or unreconciled input', t => fixture(async ({statePath, invoke}) => {
  const badInputs = [
    ['changed snapshot', {...request(), snapshot: JSON.stringify(legacy)}, 'SOURCE_CHANGED'],
    ['outstanding delivery', request({...legacy, pending: [{uid: 5, phase: 'uncertain'}]}), 'STATE_REJECTED'],
    ['different mailbox generation', request({...legacy, uidValidity: '778'}), 'STATE_REJECTED'],
    ['unproven numeric generation with accepted records', request({...legacy, uidValidity: 777}), 'STATE_REJECTED'],
    ['missing evidence', request(legacy, confirmations.slice(1)), 'ACCEPTANCE_REJECTED'],
    ['outside the completed UID range', request(legacy, [{...confirmations[0], uid: 5}, confirmations[1]]), 'ACCEPTANCE_REJECTED'],
    ['wrong provider reference', request(legacy, [{...confirmations[0], messageId: 'wrong-ref'}, confirmations[1]]), 'ACCEPTANCE_REJECTED'],
    ['duplicate receipt', request(legacy, [confirmations[0], confirmations[0]]), 'ACCEPTANCE_REJECTED'],
    ['extra evidence', request(legacy, [...confirmations, {uid: 3, messageId: 'extra-ref'}]), 'ACCEPTANCE_REJECTED'],
    ['duplicate accepted record', request({...legacy, accepted: [legacy.accepted[0], legacy.accepted[0]]}), 'ACCEPTANCE_REJECTED'],
  ];
  for (const [label, input, error] of badInputs) {
    await t.test(label, async () => {
      const result = invoke('src/typed/prepare-v1-cutover.ts', input);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout), {error});
      await assert.rejects(readFile(statePath), {code: 'ENOENT'});
    });
  }
}));

test('prepare cutover retains the documented empty-history compatibility', () => fixture(async ({invoke}) => {
  const result = invoke('src/typed/prepare-v1-cutover.ts', request({
    ...legacy, uidValidity: 777, pending: {}, accepted: {},
  }, []));
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const candidate = JSON.parse(result.stdout);
  assert.deepEqual(candidate.cursor, {uidValidity: '777', afterUid: 4, upperUid: 7});
  assert.deepEqual(candidate.accepted, []);
}));

test('prepare cutover requires the original Seoul boundary date and a resume-only configuration', () => fixture(async ({invoke, configure}) => {
  for (const patch of [
    {startBoundary: {...boundary, date: '2025-12-31', utc: '2025-12-30T15:00:00.000Z'}},
    {startBoundary: {...boundary, timeZone: 'Etc/UTC', utc: '2026-01-01T00:00:00.000Z'}},
    {statePolicy: 'initialize-empty'},
  ]) {
    await configure(patch);
    const result = invoke('src/typed/prepare-v1-cutover.ts', request());
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), {error: 'CONFIG_REJECTED'});
  }
}));
