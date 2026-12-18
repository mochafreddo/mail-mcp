import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {workflow} from '../src/mailbox-workflow.js';
import {catchupRead} from '../src/catchup-read.js';
import {syntheticInbox} from './fixtures/catchup-imap.mjs';
import {notifications} from '../src/typed/notification-automation.ts';

const schedule={intervalMinutes:15,destination:'test-room'};
const enable={action:'enable',...schedule};
const tick={action:'tick'};

async function setup(t){
  const dir=await mkdtemp(path.join(tmpdir(),'notification-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'state.json');
  const state=async()=>JSON.parse(await readFile(file,'utf8'));
  const jobs=new Map(),received=[];
  const scheduler={
    verify:async(account,choice)=>account==='primary'&&choice.intervalMinutes===15,
    read:async account=>jobs.get(account)??null,
    replace:async(account,choice)=>choice?jobs.set(account,structuredClone(choice)):jobs.delete(account)
  };
  const receiver={
    verify:async destination=>destination==='test-room',
    async send({destination,deliveryId,body}){
      const {pending}=await state();
      received.push({destination,deliveryId,uid:body.uid,pending,acceptanceRef:randomUUID()});
    },
    lookup:async(destination,id)=>received.find(r=>r.destination===destination&&r.deliveryId===id)
  };
  function inbox(uidNext){
    const connection=syntheticInbox({uidNext});
    t.after(()=>connection.close());
    return catchupRead(connection);
  }
  const run=(input,uidNext=3,parent={scheduler,receiver})=>notifications(input,parent,{file,mail:inbox(uidNext)});
  return {file,run,state,jobs,received,scheduler,receiver,inbox};
}

test('parent opt-in, restart, receiver acceptance, disable and resume preserve the monitor',async t=>{
  const {run,state,jobs,received,file}=await setup(t);
  assert.equal((await run(tick)).status,'DISABLED');
  await assert.rejects(state(),{code:'ENOENT'});
  assert.equal((await run(enable,2)).status,'ENABLED');
  assert.deepEqual([...jobs],[['primary',schedule]]);
  assert.equal((await run(enable)).status,'ENABLED');
  assert.equal((await state()).cursor.afterUid,1);
  assert.equal((await run(tick)).status,'SEND_ACCEPTED');
  assert.equal(received.length,1);
  const [record]=received;
  assert.equal(record.uid,2);
  assert.equal(record.destination,schedule.destination);
  assert.equal(record.pending.phase,'uncertain');
  assert.equal(record.pending.deliveryId,record.deliveryId);
  assert.deepEqual((await state()).accepted,[{
    deliveryId:record.deliveryId,acceptanceRefHash:createHash('sha256').update(record.acceptanceRef).digest('hex')
  }]);
  const saved=await readFile(file);
  assert.equal((await run({action:'disable'})).status,'DISABLED');
  assert.equal(jobs.size,0);
  assert.equal((await run(tick)).status,'DISABLED');
  assert.deepEqual(await readFile(file),saved);
  await run(enable);
  assert.equal((await run(tick)).status,'CAUGHT_UP');
  assert.equal(received.length,1);
});

test('missing or unverified automation leaves on-demand reading available',async t=>{
  const {run,state,scheduler,receiver,inbox,jobs}=await setup(t);
  for(const parent of [{},{receiver},{scheduler},{scheduler,receiver:{...receiver,lookup:undefined}},
    {scheduler:{...scheduler,verify:async()=>false},receiver},{scheduler,receiver:{...receiver,verify:async()=>false}}]){
    assert.equal((await run(enable,2,parent)).status,'AUTOMATION_UNAVAILABLE');
  }
  for(const invalid of [{...enable,intervalMinutes:0},{...enable,destination:' '},{action:'enable'}]){
    await assert.rejects(run(invalid));
  }
  assert.equal(jobs.size,0);
  await assert.rejects(state(),{code:'ENOENT'});
  const page=await inbox(3).page({uidValidity:'777',afterUid:0,upperUid:2});
  assert.deepEqual(page.messages.map(m=>m.uid),[1,2]);
});

test('an unconfirmed schedule change leaves no job running',async t=>{
  const {scheduler,run,jobs,received}=await setup(t);
  const replace=scheduler.replace;
  scheduler.replace=(account,choice)=>replace(account,choice&&{...choice,destination:'wrong-room'});
  await assert.rejects(run(enable,2),{message:'SCHEDULE_CHANGE_UNCONFIRMED'});
  assert.equal(jobs.size,0);
  scheduler.replace=async(account,choice)=>{
    await replace(account,choice);
    if(choice)throw Error('timeout');
  };
  await assert.rejects(run(enable,2),{message:'SCHEDULE_CHANGE_UNCONFIRMED'});
  assert.equal(jobs.size,0);
  assert.equal((await run(tick)).status,'DISABLED');
  assert.deepEqual(received,[]);
});

test('a scheduled tick rechecks receiver support before reading or reserving',async t=>{
  const {receiver,run,state,received}=await setup(t);
  await run(enable,2);
  const before=await state();
  receiver.verify=async()=>false;
  assert.equal((await run(tick)).status,'AUTOMATION_UNAVAILABLE');
  assert.deepEqual(await state(),before);
  assert.deepEqual(received,[]);
});

for(const failure of ['timeout','no receipt','wrong destination','wrong delivery','blank reference']){
  test(`parent never resends after ${failure}`,async t=>{
    const {run,state,received,receiver,file}=await setup(t);
    await run(enable,2);
    const send=receiver.send;
    receiver.send=async message=>{
      await send(message);
      if(failure==='timeout')throw Error('timeout after receipt');
    };
    receiver.lookup=async()=>{
      const [entry]=received;
      if(failure==='wrong destination')return {...entry,destination:'another-room'};
      if(failure==='wrong delivery')return {...entry,deliveryId:'0'.repeat(64)};
      if(failure==='blank reference')return {...entry,acceptanceRef:' '};
    };
    assert.equal((await run(tick)).status,'DELIVERY_RECONCILIATION_REQUIRED');
    assert.equal((await state()).pending.phase,'uncertain');
    assert.deepEqual((await state()).accepted,[]);
    assert.equal((await run(tick)).status,'DELIVERY_RECONCILIATION_REQUIRED');
    assert.equal(received.length,1);
    const [{deliveryId,acceptanceRef}]=received;
    await workflow({action:'accepted',deliveryId,acceptanceRef},{file});
    assert.equal((await run(tick)).status,'CAUGHT_UP');
    assert.equal(received.length,1);
  });
}

test('continuity failure stops the parent job even if UIDNEXT later recovers',async t=>{
  const {run,jobs,received,state}=await setup(t);
  await run(enable,3);
  const before=await state();
  await assert.rejects(run(tick,2),{message:'CURSOR_REJECTED'});
  assert.equal(jobs.size,0);
  assert.equal((await run(tick,3)).status,'DISABLED');
  assert.deepEqual(await state(),before);
  assert.deepEqual(received,[]);
});
