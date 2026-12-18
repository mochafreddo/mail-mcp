import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { prepare, report } from '../src/support.js';

const setup = { kind: 'ordinary', os: 'windows', arch: 'x64', agent: 'codex', stage: 'install', code: 'EACCES' };
const runtime = { ...setup, os: 'macos', arch: 'arm64', stage: 'search', code: 'IMAP_UNAVAILABLE' };
const leak = 'Person person@example.invalid passphrase mail subject /Users/person C:\\Users\\Person server.internal';

for (const sample of [setup, runtime]) {
  test(`${sample.stage} exposes only a fixed report and refuses contaminated input`, () => {
    const draft = prepare(sample);
    assert.equal(draft.status, 'draft');
    assert.match(draft.body, /App version: \d+\.\d+\.\d+/);
    assert.ok(draft.body.includes(sample.code));
    for (const key of [...Object.keys(sample), 'steps', 'logs', 'version', 'host', 'email']) {
      assert.deepEqual(prepare({ ...sample, [key]: leak }), { status: 'internal-support' });
    }
  });
}

test('standalone draft needs no MCP configuration and never echoes parse errors', () => {
  for (const input of [JSON.stringify(setup), leak]) {
    const result = spawnSync(process.execPath, ['src/support.js'], { input, encoding: 'utf8', env: {} });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), input === leak ? { status: 'internal-support' } : prepare(setup));
  }
});

const endpoint = 'repos/mochafreddo/mail-mcp/issues';
const destination = 'https://github.com/mochafreddo/mail-mcp/issues';
const issue = { number: 42, html_url: destination + '/42' };
const empty = { incomplete_results: false, total_count: 0, items: [] };
const yes = preview => 'POST ' + preview.challenge;

test('private and uncertain cases stop before search or approval', async () => {
  const calls = [];
  const record = value => calls.push(value);
  for (const kind of ['security', 'sensitive', undefined]) {
    const result = await report({ ...runtime, kind }, record, record);
    assert.deepEqual(result, { status: kind === 'security' ? 'private-security' : 'internal-support' });
  }
  await report({ ...setup, logs: leak }, record, record);
  assert.deepEqual(calls, []);
});

test('safe search returns only canonical duplicate links', async () => {
  const calls = [];
  const result = await report(setup, assert.fail, path => {
    calls.push(decodeURIComponent(path));
    return { ...empty, total_count: 1, items: [{ ...issue, body: leak }] };
  });
  assert.deepEqual(calls, ['search/issues?q=repo:mochafreddo/mail-mcp is:issue in:title "Mail MCP install failure on windows (EACCES)"']);
  assert.deepEqual(result, { status: 'duplicates', urls: [issue.html_url] });
});

test('missing access, partial search and unsafe links leave an unsent draft', async () => {
  for (const request of [
    () => { throw new Error(leak); },
    () => ({ ...empty, incomplete_results: true }),
    () => ({ ...empty, total_count: 1, items: [{ ...issue, html_url: leak }] }),
  ]) assert.deepEqual(await report(setup, assert.fail, request), prepare(setup));
});

test('rejection and approval from a different preview permit no write', async () => {
  let stale;
  const calls = [];
  const search = path => { calls.push(path); return empty; };
  const first = await report(setup, preview => { stale = yes(preview); return 'NO'; }, search);
  assert.equal(first.status, 'cancelled');
  assert.equal((await report(runtime, () => stale, search)).status, 'cancelled');
  const changed = await report(setup, preview => {
    preview.body = leak;
    return yes(preview);
  }, search);
  assert.equal(changed.status, 'cancelled');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(path => path.startsWith('search/issues?')));
});

test('only the previewed bytes go to the approved destination once and are read back', async () => {
  const calls = [];
  let preview;
  const result = await report(runtime, value => {
    preview = { ...value };
    return yes(value);
  }, (path, payload) => {
    calls.push([path, payload]);
    if (path === endpoint) return issue;
    if (path === endpoint + '/42') return { ...issue, ...calls[1][1] };
    return empty;
  });
  assert.equal(preview.destination, destination);
  assert.deepEqual(calls.slice(1), [[endpoint, { title: preview.title, body: preview.body }], [endpoint + '/42', undefined]]);
  assert.deepEqual(result, { status: 'posted', url: issue.html_url });
  assert.ok(!JSON.stringify(calls).includes(leak));
});

test('unknown creation or mismatched readback never retries or claims success', async () => {
  for (const response of [null, { ...issue, html_url: leak }, issue]) {
    let posts = 0;
    const result = await report(setup, yes, (path, payload) => {
      if (payload) {
        posts++;
        if (!response) throw new Error(leak);
        return response;
      }
      if (path === endpoint + '/42') return { ...issue, body: leak };
      return empty;
    });
    assert.equal(posts, 1);
    assert.deepEqual(result, { status: 'unknown', destination });
  }
});

test('a definitive posting refusal leaves the sanitized draft', async () => {
  const result = await report(runtime, yes, (path, payload) => payload ? { rejected: true } : empty);
  assert.deepEqual(result, prepare(runtime));
});

test('a second session cannot re-post an uncertain submission while search is stale', async t => {
  const {mkdtempSync,rmSync,realpathSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const home=mkdtempSync(join(realpathSync(tmpdir()),'mail-report-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  let writes=0;
  const tracker=(_path,payload)=>{
    if (!payload) return empty;
    writes++;
    throw Error('timeout');
  };
  for (let attempt=0;attempt<2;attempt++) {
    assert.equal((await report(setup,yes,tracker,home)).status,'unknown');
  }
  assert.equal(writes,1);
});

test('failed duplicate search cannot turn a reserved submission back into a draft',async t=>{
  const {mkdtempSync,rmSync,realpathSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const home=mkdtempSync(join(realpathSync(tmpdir()),'mail-report-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const tracker=(_path,payload)=>{if(payload)throw Error('timeout');return empty;};
  assert.equal((await report(setup,yes,tracker,home)).status,'unknown');
  for(const request of [()=>{throw Error('offline');},()=>({...empty,incomplete_results:true}),()=>empty]){
    assert.equal((await report(setup,assert.fail,request,home)).status,'unknown');
  }
});
