import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {readEnvelope} from '../src/employee-channel.js';

const input = {username:'user@example.invalid', password:'synthetic', profile:null};
const wire = JSON.stringify(input);

test('native credentials can span pipe chunks, including UTF-8 boundaries', async () => {
  const value = {...input, password:'테스트'};
  const bytes = Buffer.from(JSON.stringify(value)+'\n');
  const chunks = Array.from(bytes, byte=>Buffer.from([byte]));
  assert.deepEqual(await readEnvelope(Readable.from(chunks)),value);
});

test('reject incomplete, oversized and mismatched native credentials without echoing input', async () => {
  for (const frame of [wire, 'x'.repeat(16385)+'\n', 'synthetic\n',
    JSON.stringify({...input,profile:{username:'other@example.invalid'}})+'\n',
    JSON.stringify({...input,host:'other.invalid'})+'\n']) {
    await assert.rejects(readEnvelope(Readable.from([Buffer.from(frame)])), {message:'CREDENTIAL_REJECTED'});
  }
});

test('an idle credential pipe cannot hang startup',{skip:process.platform==='win32'},async()=>{
  const {spawnSync}=await import('node:child_process');
  const run=spawnSync(process.execPath,['src/employee.js'],{
    stdio:['ignore','pipe','pipe','pipe'],env:{},encoding:'utf8',timeout:15000
  });
  assert.equal(run.status,1);
  assert.equal(run.stderr,'CREDENTIAL_REJECTED\n');
});
