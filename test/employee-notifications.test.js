import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {employeeNotifications,employeeRuntime} from '../src/typed/employee-notifications.ts';

test('employee parent runs one retained monitor over the verified launcher and MCP stdio',{
  skip:process.platform==='win32'&&'The controlled launcher uses a POSIX shebang'
},async t=>{
  delete process.env.MAIL_MCP_CONFIG;
  const home=await mkdtemp(join(await realpath(tmpdir()),'employee-monitor-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const root=join(home,'1.0.0');
  await mkdir(root);
  const entry='launcher.mjs';
  const launcher=`#!${process.execPath}\nimport ${JSON.stringify(new URL('./fixtures/employee-monitor.mjs',import.meta.url).href)};\n`;
  await writeFile(join(root,entry),launcher,{mode:0o700});
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const file=join(home,'Library/Application Support/MailMCP/state','a'.repeat(64)+'.json');
  const state=async()=>JSON.parse(await readFile(file,'utf8'));
  const context={
    root,options:{home,platform:'darwin'},identity:'a'.repeat(64),uidValidity:'777',
    release:{version:'1.0.0',platform:'darwin',arch:process.arch,entry,files:{[entry]:hash(launcher)}},
    startBoundary:{date:null,timeZone:'UTC',utc:null},retained:false,
    async markRetained(){assert.equal((await state()).cursor.afterUid,0);context.retained=true;}
  };
  const other=employeeRuntime({...context,...context.options,identity:'b'.repeat(64)});
  assert.notEqual(other.statePath,file);
  let job=null;
  const received=[];
  const parent={
    scheduler:{
      verify:async account=>account==='primary',
      read:async()=>job,
      replace:async(_account,choice)=>{if(choice)assert.equal(context.retained,true);job=choice;}
    },
    receiver:{
      verify:async destination=>destination==='room',
      async send({destination,deliveryId,body}){
        received.push({destination,deliveryId,uid:body.uid,pending:(await state()).pending,acceptanceRef:'service-ref'});
      },
      lookup:async(destination,id)=>received.find(entry=>entry.destination===destination&&entry.deliveryId===id)
    }
  };
  const run=input=>employeeNotifications(input,parent,{...context});
  const enable={action:'enable',intervalMinutes:5,destination:'room'};
  const tick={action:'tick'};
  const inbox=(uidNext,mode)=>writeFile(join(home,'inbox.json'),JSON.stringify({uidNext,mode}));
  assert.equal((await run(tick)).status,'DISABLED');
  await assert.rejects(run({action:'init',uidValidity:'777',afterUid:0}),/INPUT_REJECTED/);
  for(const mode of ['missing','extra','foreign']){
    await inbox(2,mode);
    await assert.rejects(run(enable),mode==='foreign'?/MCP_CONFIG_MISMATCH/:/MCP_UNAVAILABLE/);
    await assert.rejects(state(),{code:'ENOENT'});
    assert.equal(job,null);
  }
  await inbox(1);
  assert.equal((await run(enable)).status,'ENABLED');
  assert.equal(context.retained,true);
  await inbox(3);
  assert.equal((await run(tick)).status,'SEND_ACCEPTED');
  const [receipt]=received;
  assert.equal(receipt.uid,1);
  assert.equal(receipt.pending.phase,'uncertain');
  assert.equal(receipt.pending.deliveryId,receipt.deliveryId);
  assert.deepEqual((await state()).accepted,[{deliveryId:receipt.deliveryId,acceptanceRefHash:hash('service-ref')}]);
  parent.receiver.lookup=async()=>undefined;
  assert.equal((await run(tick)).status,'DELIVERY_RECONCILIATION_REQUIRED');
  const pending=await readFile(file);
  assert.equal((await run(enable)).status,'DELIVERY_RECONCILIATION_REQUIRED');
  assert.equal((await run(tick)).status,'DELIVERY_RECONCILIATION_REQUIRED');
  assert.deepEqual(await readFile(file),pending);
  const {deliveryId,acceptanceRef}=received[1];
  assert.deepEqual((await run({action:'status'})).pending,{deliveryId,phase:'uncertain'});
  assert.equal((await run({action:'accepted',deliveryId,acceptanceRef})).status,'SEND_ACCEPTED');
  assert.equal((await run({action:'disable'})).status,'DISABLED');
  const saved=await readFile(file);
  assert.equal((await run(enable)).status,'ENABLED');
  assert.deepEqual(await readFile(file),saved);
  await inbox(3,'reset');
  await assert.rejects(run(tick),/UIDVALIDITY_RESET_REQUIRED/);
  assert.equal(job,null);
  assert.deepEqual(await readFile(file),saved);
  await inbox(3);
  await rename(file,file+'.retained');
  await assert.rejects(run(enable),/MIGRATION_REQUIRED/);
  await assert.rejects(state(),{code:'ENOENT'});
  assert.equal(received.length,2);
  await writeFile(join(root,entry),'altered');
  await assert.rejects(run(enable),/INTEGRITY_REJECTED/);
});
