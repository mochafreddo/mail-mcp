import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{ mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { workflow,mailboxStateSchema,initialMailboxState } from '../src/mailbox-workflow.js';
import { withStateStore } from '../src/typed/atomic-store.ts';
import { openInboxConnection } from '../src/inbox-connection.js';import { catchupRead } from '../src/catchup-read.js';
import {createFixedBackendServer as createCatchupServer} from '../src/backend-server.js';
import { probeMailbox,withCatchupAdapter } from '../src/backend-client.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { backendSchemas } from '../src/backend-protocol.js';
import { CONFIG_DIGEST } from '../src/mail-protocol.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { syntheticInbox } from './fixtures/catchup-imap.mjs';
async function fixture(run){const dir=await mkdtemp(path.join(os.tmpdir(),'mailbox-workflow-'));const file=path.join(dir,'state.json');let upper=0,validity='777',fail=false;const calls=[];
 const mail={inspect:async()=>({uidValidity:validity,uidNext:upper+1}),page:async(c,o)=>{if(validity!==c.uidValidity)throw Error('UIDVALIDITY_RESET_REQUIRED');const top=o.refreshSnapshot?upper:c.upperUid;const end=Math.min(top,c.afterUid+200);calls.push([c.afterUid,end]);return {uidValidity:validity,messages:Array.from({length:end-c.afterUid},(_,i)=>({uid:c.afterUid+i+1,messageId:`<${c.afterUid+i+1}@example.invalid>`,date:'2026-10-14',receivedAt:'2026-10-14T00:00:00.000Z',size:42,from:[]})),window:{uidValidity:validity,afterUid:c.afterUid,upperUid:end},nextCursor:{uidValidity:validity,afterUid:end,upperUid:top},hasMore:end<top};},
 windowBody:async i=>{if(fail)throw Error('BODY_FAILED');if(i.uidValidity!==validity)throw Error('UIDVALIDITY_RESET_REQUIRED');return {uid:i.uid,text:'synthetic-private-body',subject:'synthetic-private-subject',readStatePreserved:true};}};
 const call=r=>workflow(r,{file,mail});try{await run({file,dir,mail,call,calls,add:n=>upper+=n,reset:()=>validity='888',fail:v=>fail=v});}finally{await rm(dir,{recursive:true,force:true});}}
test('explicit initial boundary required; never silently baselines to newest or overwrites',()=>fixture(async f=>{
 f.add(7);await assert.rejects(f.call({action:'next'}),{message:'EXPLICIT_START_REQUIRED'});assert.equal(f.calls.length,0);
 await f.call({action:'init',uidValidity:'777',afterUid:0});await assert.rejects(f.call({action:'init',uidValidity:'777',afterUid:0}),{message:'ALREADY_INITIALIZED'});
 assert.equal((await f.call({action:'next'})).body.uid,1);
}));
test('607 offline arrivals resume across invocations and >5 page spans without content in atomic state',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(607);
 for(let uid=1;uid<=607;uid++){const next=await f.call({action:'next'});assert.equal(next.body.uid,uid);await f.call({action:'skip',deliveryId:next.deliveryId});}
 assert.equal((await f.call({action:'next'})).status,'CAUGHT_UP');
 const saved=await readFile(f.file,'utf8');assert.doesNotMatch(saved,/synthetic|subject|password|text|example/);assert.equal(JSON.parse(saved).cursor.afterUid,607);assert.equal((await stat(f.file)).mode&0o777,0o600);
 assert.ok(f.calls.every(([a,b])=>b-a<=200));
}));
test('reserve before parent send; ambiguous send halts with no automatic retry; accepted ack idempotent',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(2);const n=await f.call({action:'next'});
 assert.equal((await f.call({action:'reserve',deliveryId:n.deliveryId})).status,'SEND_RESERVED');
 assert.equal((await f.call({action:'reserve',deliveryId:n.deliveryId})).status,'DELIVERY_RECONCILIATION_REQUIRED');
 assert.equal((await f.call({action:'next'})).status,'DELIVERY_RECONCILIATION_REQUIRED');
 await assert.rejects(f.call({action:'skip',deliveryId:n.deliveryId}),{message:'DELIVERY_RECONCILIATION_REQUIRED'});
 const accepted={action:'accepted',deliveryId:n.deliveryId,acceptanceRef:'synthetic-parent-send-ref'};
 assert.equal((await f.call(accepted)).meaning,'PARENT_SEND_ACCEPTANCE_NOT_USER_READ_OR_FINAL_DELIVERY');
 assert.equal((await f.call(accepted)).alreadyRecorded,true);assert.equal((await f.call({action:'next'})).body.uid,2);
 assert.doesNotMatch(await readFile(f.file,'utf8'),/synthetic-parent-send-ref/);
}));
test('definitively unsent notification can be explicitly retried with same deliveryId; forged evidence rejected',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(1);const n=await f.call({action:'next'});await f.call({action:'reserve',deliveryId:n.deliveryId});
 await assert.rejects(f.call({action:'not-sent',deliveryId:n.deliveryId,evidence:'timeout'}));
 await f.call({action:'not-sent',deliveryId:n.deliveryId,evidence:'definitive_rejection'});
 assert.equal((await f.call({action:'next'})).deliveryId,n.deliveryId);
}));
test('body failure and UIDVALIDITY change preserve checkpoint and pending; no implicit reset',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(8);f.fail(true);await assert.rejects(f.call({action:'next'}),{message:'BODY_FAILED'});
 const before=await readFile(f.file,'utf8');assert.equal(JSON.parse(before).cursor.afterUid,0);
 f.fail(false);assert.equal((await f.call({action:'next'})).body.uid,1);f.reset();await assert.rejects(f.call({action:'next'}),{message:'UIDVALIDITY_RESET_REQUIRED'});assert.equal(await readFile(f.file,'utf8'),before);
}));
test('concurrent state operation fails closed and atomic commit failure keeps previous checkpoint',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 await withStateStore(async()=>{await assert.rejects(f.call({action:'status'}),{message:'STATE_LOCKED'});},f.file,{schema:mailboxStateSchema,initial:initialMailboxState});
 const previous=await readFile(f.file,'utf8');
 const store=async(action)=>{const s=JSON.parse(previous);await action(s,async()=>{throw Error('DISK_FAILURE');});};
 await assert.rejects(workflow({action:'init',uidValidity:'777',afterUid:0},{store:async action=>action(initialMailboxState(),async()=>{throw Error('DISK_FAILURE');})}),{message:'DISK_FAILURE'});
 assert.equal(await readFile(f.file,'utf8'),previous);
 await writeFile(f.file+'.lock','synthetic-stale-lock');await assert.rejects(f.call({action:'status'}),{message:'STATE_LOCKED'});
}));
test('checkpoint write failure removes the temporary file and preserves the previous checkpoint',t=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 f.add(1);
 const previous=await readFile(f.file);
 const open=fs.open;
 t.mock.method(fs,'open',async (file,...options)=>{
  const handle=await open(file,...options);
  if(file.startsWith(f.file+'.')&&file.endsWith('.tmp')&&options[0]==='wx'){
   t.mock.method(handle,'writeFile',async()=>{throw Error('CHECKPOINT_WRITE_FAILED');});
  }
  return handle;
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(f.call({action:'next'}),{message:'CHECKPOINT_WRITE_FAILED'});
 }finally{
  t.mock.restoreAll();
  syncBuiltinESMExports();
 }
 assert.deepEqual(await readFile(f.file),previous);
 assert.deepEqual(await readdir(f.dir),[path.basename(f.file)]);
 assert.equal((await f.call({action:'next'})).body.uid,1);
}));
test('a repeated message with a shortened sender or Message-ID is offered again',()=>fixture(async f=>{
 const page=f.mail.page;let field;
 f.mail.page=async(...args)=>{const p=await page(...args);for(const m of p.messages)Object.assign(m,{messageId:'<same@example.invalid>',shortened:[field]});return p;};
 await f.call({action:'init',uidValidity:'777',afterUid:0});let uid=0;
 for(field of ['from','messageId'])for(let copy=0;copy<2;copy++){
  f.add(1);const next=await f.call({action:'next'});assert.equal(next.body?.uid,++uid);
  await f.call({action:'reserve',deliveryId:next.deliveryId});await f.call({action:'accepted',deliveryId:next.deliveryId,acceptanceRef:'synthetic-ref'});
 }
}));
test('delivered Message-ID plus metadata dedup skips repeated UID occurrence; missing ID does not',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(3);const original=f.mail.page;
 f.mail.page=async(...args)=>{const r=await original(...args);for(const m of r.messages)m.messageId=m.uid===3?null:'<same@example.invalid>';return r;};
 const n=await f.call({action:'next'});await f.call({action:'reserve',deliveryId:n.deliveryId});await f.call({action:'accepted',deliveryId:n.deliveryId,acceptanceRef:'ref'});
 assert.equal((await f.call({action:'next'})).body.uid,3);
}));
test('an accepted UID offered again requires reconciliation for matching and different message evidence',async t=>{
 for(const sameMessage of [true,false])await t.test(sameMessage?'matching metadata':'different metadata',()=>fixture(async f=>{
  await f.call({action:'init',uidValidity:'777',afterUid:0});
  f.add(1);
  const next=await f.call({action:'next'});
  await f.call({action:'reserve',deliveryId:next.deliveryId});
  await f.call({action:'accepted',deliveryId:next.deliveryId,acceptanceRef:'synthetic-acceptance'});
  const state=JSON.parse(await readFile(f.file,'utf8'));
  state.cursor={uidValidity:'777',afterUid:0,upperUid:0};
  await writeFile(f.file,JSON.stringify(state));
  const original=f.mail.page;
  if(!sameMessage)f.mail.page=async(...args)=>{
   const page=await original(...args);
   page.messages[0].messageId='<different@example.invalid>';
   return page;
  };
  const before=await readFile(f.file);
  await assert.rejects(f.call({action:'next'}),{message:'DELIVERY_RECONCILIATION_REQUIRED'});
  const expected=JSON.parse(before);
  expected.cursor.upperUid=1;
  assert.deepEqual(JSON.parse(await readFile(f.file)),expected);
 }));
});
test('a ready delivery is held if its saved snapshot exceeds UIDNEXT, even when the page fits',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 f.add(2);
 assert.equal((await f.call({action:'next'})).status,'MESSAGE_READY');
 const state=JSON.parse(await readFile(f.file,'utf8'));
 state.cursor.upperUid=500;
 await writeFile(f.file,JSON.stringify(state));
 const before=await readFile(f.file);
 const connection=syntheticInbox({uidNext:300,beforeBody:()=>assert.fail('pending body requested after UIDNEXT regression')});
 try{
  const backend=createCatchupServer(catchupRead(connection));
  await assert.rejects(served(backend,transport=>withCatchupAdapter(mail=>workflow({action:'next'},{file:f.file,mail}),transport)),{message:'CURSOR_REJECTED'});
  assert.deepEqual(await readFile(f.file),before);
 }finally{connection.close();}
}));
test('changed message evidence at a pending UID requires reconciliation before reading it as ready',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 f.add(1);
 const before=await f.call({action:'next'});
 assert.equal(before.status,'MESSAGE_READY');
 const saved=await readFile(f.file);
 const read=f.mail.windowBody;
 f.mail.windowBody=async input=>({...await read(input),messageId:'<different@example.invalid>',date:'2026-10-14',size:42,from:[]});
 await assert.rejects(f.call({action:'next'}),{message:'DELIVERY_RECONCILIATION_REQUIRED'});
 assert.deepEqual(await readFile(f.file),saved);
}));
const summary={uid:1,messageId:'<1@example.invalid>',subject:'synthetic',from:[],to:[],date:'2026-10-14T00:00:00.000Z',receivedAt:'2026-10-14T00:00:00.000Z',size:4,read:false};
function backendMail(overrides={}){const mail={inspect:async()=>({mailbox:'INBOX',uidValidity:'777',uidNext:2,startBoundary:{date:'2026-01-01',timeZone:'Etc/UTC',utc:'2026-01-01T00:00:00.000Z'}}),page:async()=>({mailbox:'INBOX',messages:[summary],uidValidity:'777',window:{uidValidity:'777',afterUid:0,upperUid:1},nextCursor:{uidValidity:'777',afterUid:1,upperUid:1},hasMore:false}),windowBody:async()=>{const {receivedAt,...m}=summary;return {mailbox:'INBOX',uidValidity:'777',...m,text:'synthetic',bodyBytes:9,bodyMayBeTruncated:false,attachments:[],readStatePreserved:true,contentTrust:'Untrusted mail'};}};return {...mail,...overrides};}
async function served(server,run){const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);try{return await run(()=>a);}finally{await server.close();}}
const inspectOutput={configDigest:CONFIG_DIGEST,account:'primary',mailbox:'INBOX',uidValidity:'777',uidNext:2,startBoundary:{date:'2026-01-01',timeZone:'Etc/UTC',utc:'2026-01-01T00:00:00.000Z'}};
function contractServer({fetchResult,page=inspectOutput,inspectResult={content:[{type:'text',text:'{}'}],structuredContent:inspectOutput}}){const server=new McpServer({name:'synthetic-contract',version:'1'});
 for(const method of ['list','search','fetch'])server.registerTool('mail_'+method,{inputSchema:backendSchemas[method]},async raw=>method==='fetch'?fetchResult():raw.inspect?inspectResult:{content:[{type:'text',text:'{}'}],structuredContent:page});return server;}
const window1={uidValidity:'777',afterUid:0,upperUid:1};
test('probe rejects incomplete inspection even with the correct configuration digest',async()=>{
 const inspectResult={content:[],structuredContent:{configDigest:CONFIG_DIGEST}};
 assert.deepEqual(await served(contractServer({inspectResult}),probeMailbox),{stage:'MCP',error:'MCP_CONFIG_MISMATCH'});
});
for(const existing of [0,7]){
 test(`activate excludes ${existing} existing messages and includes an arrival during activation`,()=>fixture(async f=>{
  f.add(existing);
  assert.equal((await f.call({action:'status'})).status,'EXPLICIT_START_REQUIRED');
  await assert.rejects(f.call({action:'activate',afterUid:42}));
  let inspections=0;
  const server=createCatchupServer(backendMail({
   async inspect(){
    inspections++;
    await assert.rejects(f.call({action:'status'}),{message:'STATE_LOCKED'});
    f.add(1);
    return {...inspectOutput,uidNext:existing+inspections};
   },
   async page(){assert.fail('activation read mail');},
   async windowBody(){assert.fail('activation fetched a body');}
  }));
  const start=await served(server,transport=>withCatchupAdapter(mail=>workflow({action:'activate'},{mail,file:f.file}),transport));
  assert.equal(inspections,1);
  assert.equal(start.status,'ACTIVATED');
  assert.deepEqual(start.cursor,{uidValidity:'777',afterUid:existing,upperUid:existing});
  const next=await f.call({action:'next'});
  assert.equal(next.body.uid,existing+1);
  assert.deepEqual(f.calls,[[existing,existing+1]]);
 }));
}
test('activate validates the full retained snapshot without resetting ready, uncertain or accepted state',()=>fixture(async f=>{
 let uidNext=1,uidValidity='777';
 f.mail.inspect=async()=>({uidNext,uidValidity});
 await f.call({action:'activate'});
 f.add(3);
 const {deliveryId}=await f.call({action:'next'});
 uidNext=5;
 async function resume(expected){
  const before=await readFile(f.file);
  assert.equal((await f.call({action:'activate'})).status,expected);
  const retained=JSON.parse(before);
  retained.cursor.upperUid=4;
  assert.deepEqual(JSON.parse(await readFile(f.file)),retained);
  const resumed=await readFile(f.file);
  assert.equal((await f.call({action:'activate'})).status,expected);
  assert.deepEqual(await readFile(f.file),resumed);
 }
 await resume('RESUMED');
 await f.call({action:'reserve',deliveryId});
 await resume('DELIVERY_RECONCILIATION_REQUIRED');
 await f.call({action:'accepted',deliveryId,acceptanceRef:'receiver-id'});
 assert.equal((await f.call({action:'next'})).body.uid,2);
 await resume('RESUMED');
 const before=await readFile(f.file);
 uidNext=3;
 await assert.rejects(f.call({action:'activate'}),{message:'CURSOR_REJECTED'});
 uidNext=5;uidValidity='888';
 await assert.rejects(f.call({action:'activate'}),{message:'UIDVALIDITY_RESET_REQUIRED'});
 assert.deepEqual(await readFile(f.file),before);
}));
test('reactivation remembers UIDNEXT without skipping unprocessed mail',()=>fixture(async f=>{
 let uidNext=101;
 f.mail.inspect=async()=>({uidNext,uidValidity:'777'});
 await f.call({action:'activate'});
 uidNext=150;
 await f.call({action:'activate'});
 const before=await readFile(f.file);
 uidNext=130;
 await assert.rejects(f.call({action:'activate'}),{message:'CURSOR_REJECTED'});
 assert.deepEqual(await readFile(f.file),before);
 uidNext=150;
 f.add(149);
 assert.equal((await f.call({action:'next'})).body.uid,101);
}));
test('activate rejects invalid metadata before publishing a baseline',()=>fixture(async f=>{
 for(const uidNext of [0,1.25,4294967297]){
  const inspectResult={content:[],structuredContent:{...inspectOutput,uidNext}};
  await assert.rejects(served(contractServer({inspectResult}),transport=>withCatchupAdapter(
   mail=>workflow({action:'activate'},{mail,file:f.file}),transport)),{message:'OUTPUT_REJECTED'});
 }
 await assert.rejects(readFile(f.file),{code:'ENOENT'});
}));
test('activate observes the current frontier even on an already connected adapter',()=>fixture(async f=>{
 let uidNext=1;
 const server=createCatchupServer(backendMail({inspect:async()=>({...inspectOutput,uidNext})}));
 await served(server,transport=>withCatchupAdapter(async mail=>{
  assert.equal((await mail.inspect()).uidNext,1);
  uidNext=8;
  const start=await workflow({action:'activate'},{file:f.file,mail});
  assert.equal(start.cursor.afterUid,7);
 },transport));
}));
test('activate through the CLI leaves populated INBOX history readable and silent',()=>fixture(async f=>{
 const {invoke}=await cliFixture(f,'missing-text');
 const start=invoke({action:'activate'},undefined,['--monitor-evidence']);
 assert.equal(start.status,0,start.stdout);
 assert.equal(JSON.parse(start.stderr).action,'activate');
 assert.deepEqual(JSON.parse(start.stdout).cursor,{uidValidity:'777',afterUid:2,upperUid:2});
 assert.equal(JSON.parse(invoke({action:'next'}).stdout).status,'CAUGHT_UP');
 const connection=syntheticInbox();
 try{
  const page=await catchupRead(connection).page({uidValidity:'777',afterUid:0,upperUid:2});
  assert.deepEqual(page.messages.map(m=>m.uid),[1,2]);
 }finally{connection.close();}
}));
test('monitor next reaches catch-up through the catch-up adapter and backend server in one process',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 const result=await served(createCatchupServer(backendMail()),transport=>withCatchupAdapter(mail=>workflow({action:'next'},{file:f.file,mail}),transport));
 assert.equal(result.status,'MESSAGE_READY');assert.equal(result.body.uid,1);assert.equal(result.body.text,'synthetic');assert.equal(f.calls.length,0);
}));
test('workflow returns the metadata-only body supplied by its adapter',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 f.add(1);
 const body={uid:1,subject:'Synthetic subject',text:null,bodyUnavailable:'NO_TEXT_BODY',readStatePreserved:true};
 f.mail.windowBody=async()=>body;

 const next=await f.call({action:'next'});
 assert.equal(next.status,'MESSAGE_READY');
 assert.deepEqual(next.body,body);
 assert.doesNotMatch(await readFile(f.file,'utf8'),/Synthetic subject|NO_TEXT_BODY/);
}));
test('monitor next rejects bodies without the pending UID and preserves the delivery for retry',async t=>{
 const metadataOnly={text:null,bodyUnavailable:'NO_TEXT_BODY',readStatePreserved:true};
 for(const [name,body] of [
  ['text with a different UID',{uid:2,text:'synthetic',readStatePreserved:true}],
  ['metadata only with a different UID',{...metadataOnly,uid:2}],
  ['metadata only without a UID',metadataOnly]
 ])await t.test(name,()=>fixture(async f=>{
  await f.call({action:'init',uidValidity:'777',afterUid:0});
  f.add(2);
  const first=await f.call({action:'next'});
  assert.equal(first.status,'MESSAGE_READY');
  assert.equal(first.body.uid,1);
  const previous=await readFile(f.file);
  const readBody=f.mail.windowBody;
  f.mail.windowBody=async()=>body;

  await assert.rejects(f.call({action:'next'}),{message:'OUTPUT_REJECTED'});
  assert.deepEqual(await readFile(f.file),previous);

  f.mail.windowBody=readBody;
  assert.deepEqual(await f.call({action:'next'}),first);
 }));
});
test('monitor resumes a pending message without usable text and advances after acceptance',async t=>{
 for(const body of ['missing-text','unsupported-mime']) await t.test(body,()=>fixture(async f=>{
  await f.call({action:'init',uidValidity:'777',afterUid:0});
  const next=async()=>{
   const connection=syntheticInbox({body});
   try {
    return await served(createCatchupServer(catchupRead(connection)),transport=>
     withCatchupAdapter(mail=>workflow({action:'next'},{file:f.file,mail}),transport));
   } finally {connection.close();}
  };

  const ready=await next();
  assert.equal(ready.status,'MESSAGE_READY');
  assert.equal(ready.body.uid,1);
  assert.equal(ready.body.subject,'Synthetic subject 1');
  assert.deepEqual(ready.body.attachments,[{filename:'synthetic.pdf',contentType:'application/pdf',size:42}]);
  assert.equal(ready.body.text,null);
  assert.equal(ready.body.bodyUnavailable,'NO_TEXT_BODY');
  assert.equal(ready.body.readStatePreserved,true);
  assert.doesNotMatch(await readFile(f.file,'utf8'),/Synthetic subject|synthetic\.pdf|NO_TEXT_BODY/);

  assert.deepEqual(await next(),ready);
  assert.equal((await f.call({action:'reserve',deliveryId:ready.deliveryId})).status,'SEND_RESERVED');
  assert.equal((await f.call({action:'accepted',deliveryId:ready.deliveryId,acceptanceRef:'synthetic-ref'})).status,'SEND_ACCEPTED');
  const following=await next();
  assert.equal(following.status,'MESSAGE_READY');
  assert.equal(following.body.uid,2);
  assert.equal(following.body.text,'Synthetic body');
 }));
});
test('monitor offers a deeply nested HTML message and advances after skip',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 const next=async()=>{
  const connection=syntheticInbox({html:'<p>Readable start</p>'+'<div>'.repeat(5500)+'innermost'});
  try {
   return await served(createCatchupServer(catchupRead(connection)),transport=>
    withCatchupAdapter(mail=>workflow({action:'next'},{file:f.file,mail}),transport));
  } finally {connection.close();}
 };
 const ready=await next();
 assert.equal(ready.status,'MESSAGE_READY');
 assert.equal(ready.body.uid,1);
 assert.match(ready.body.text,/^Readable start/);
 assert.equal(ready.body.bodyMayBeTruncated,true);
 await f.call({action:'skip',deliveryId:ready.deliveryId});
 assert.equal((await next()).body.uid,2);
}));
test('a body read timeout remains a failure through catch-up and leaves the delivery pending',t=>fixture(async f=>{
 t.mock.timers.enable({apis:['setTimeout']});
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 const started=Promise.withResolvers();
 const stalled=Promise.withResolvers();
 const connection=syntheticInbox({beforeBody:()=>{
  started.resolve();
  return stalled.promise;
 }});
 try {
  await served(createCatchupServer(catchupRead(connection)),async transport=>{
   const result=withCatchupAdapter(mail=>workflow({action:'next'},{file:f.file,mail}),transport);
   const failure=assert.rejects(result,{message:'TIMEOUT'});
   await started.promise;
   const pending=await readFile(f.file,'utf8');
   t.mock.timers.tick(30000);
   await failure;
   assert.equal(await readFile(f.file,'utf8'),pending);
  });
  const status=await f.call({action:'status'});
  assert.equal(status.cursor.afterUid,0);
  assert.equal(status.pending.phase,'ready');
 } finally {
  stalled.resolve();
  connection.close();
 }
}));

test('metadata-only delivery still fails if the Seen flag changes',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 const connection=syntheticInbox({changedReadState:true});
 try {
  await served(createCatchupServer(catchupRead(connection)),transport=>
   assert.rejects(withCatchupAdapter(mail=>workflow({action:'next'},{file:f.file,mail}),transport),{message:'READ_STATE_CHANGED'}));
  const status=await f.call({action:'status'});
  assert.equal(status.cursor.afterUid,0);
  assert.equal(status.pending.phase,'ready');
 } finally {connection.close();}
}));

async function cliFixture(f,body,entry='src/workflow-command.js',inbox={}) {
 const configFile=path.join(f.dir,'runtime.json');
 const installRoot=path.join(f.dir,'backend');
 const launches=path.join(f.dir,'bridge-launches');
 const config=JSON.parse(await readFile(new URL('./fixtures/runtime-config.json',import.meta.url)));
 await mkdir(installRoot);
 await writeFile(configFile,JSON.stringify({...config,installRoot,statePath:f.file}),{mode:0o600});
 const bridge=`#!${process.execPath}
import {appendFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(launches)},'started\\n');
process.env.MAIL_MCP_CONFIG=${JSON.stringify(configFile)};
const {syntheticInbox}=await import(${JSON.stringify(new URL('./fixtures/catchup-imap.mjs',import.meta.url).href)});
const {catchupRead}=await import(${JSON.stringify(new URL('../src/catchup-read.js',import.meta.url).href)});
const {createFixedBackendServer}=await import(${JSON.stringify(new URL('../src/backend-server.js',import.meta.url).href)});
const {StdioServerTransport}=await import(${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js'))});
await createFixedBackendServer(catchupRead(syntheticInbox(${JSON.stringify({body,...inbox})}))).connect(new StdioServerTransport());
`;
 await writeFile(path.join(installRoot,'MailMcpBridge'),bridge,{mode:0o700});
 const invoke=(input,preload,args=[])=>spawnSync(
  process.execPath,[...(preload?['--import',preload]:[]),entry,...args],
  {input:JSON.stringify(input),env:{PATH:'/usr/bin:/bin',MAIL_MCP_CONFIG:configFile},encoding:'utf8',timeout:5000}
 );
 return {invoke,launches};
}

test('workflow CLI emits bounded scheduler evidence separately from the workflow result',()=>fixture(async f=>{
 const {invoke,launches}=await cliFixture(f,'missing-text');
 assert.equal(invoke({action:'init',uidValidity:'777',afterUid:0}).status,0);
 const state=JSON.parse(await readFile(f.file,'utf8'));
 state.cursor={uidValidity:'777',afterUid:3,upperUid:3};
 await writeFile(f.file,JSON.stringify(state));
 const before=await readFile(f.file);
 const failed=invoke({action:'next'},undefined,['--monitor-evidence']);
 assert.equal(failed.status,1,failed.error?.message);
 assert.deepEqual(JSON.parse(failed.stdout),{error:'CURSOR_REJECTED'});
 const event=JSON.parse(failed.stderr);
 assert.equal(event.action,'next');
 assert.equal(event.error,'CURSOR_REJECTED');
 assert.equal(event.stage,'mailbox-continuity');
 assert.equal(event.attempts,1);
 assert.ok(Number.isFinite(Date.parse(event.startedAt))&&event.durationMs>=0);
 assert.deepEqual(event.continuity,{
  afterUid:3,upperUid:3,uidNext:3,uidValidityMatches:true,
  responseUidNext:null,responseUidValidityMatches:null,authCommandCount:0
 });
 assert.doesNotMatch(failed.stderr,/synthetic|subject|sender|pass/);
 assert.deepEqual(await readFile(f.file),before);
 assert.equal(await readFile(launches,'utf8'),'started\n');
}));

test('UIDVALIDITY change at initial inspection reaches the CLI without writing state',()=>fixture(async f=>{
 const {invoke}=await cliFixture(f,'missing-text',undefined,{uidValidity:888});
 assert.equal(invoke({action:'init',uidValidity:'777',afterUid:0}).status,0);
 const before=await readFile(f.file);
 const failed=invoke({action:'next'},undefined,['--monitor-evidence']);
 assert.equal(failed.status,1,failed.error?.message);
 assert.deepEqual(JSON.parse(failed.stdout),{error:'UIDVALIDITY_RESET_REQUIRED'});
 assert.equal(JSON.parse(failed.stderr).continuity.uidValidityMatches,false);
 assert.deepEqual(await readFile(f.file),before);
}));
test('initial mailbox failure from a different backend configuration remains a configuration mismatch',()=>{
 const inspectResult={isError:true,content:[{type:'text',text:JSON.stringify({error:'UIDVALIDITY_RESET_REQUIRED',configDigest:'a'.repeat(64)})}]};
 return served(contractServer({inspectResult}),transport=>assert.rejects(
  withCatchupAdapter(mail=>mail.page({uidValidity:'777',afterUid:0,upperUid:0},{refreshSnapshot:true}),transport),
  {message:'MCP_CONFIG_MISMATCH'}
 ));
});

test('workflow CLI distinguishes expunged and out-of-boundary pending deliveries',async t=>{
 for (const [body,error] of [['expunged','NOT_FOUND'],['outside','OUTSIDE_START_BOUNDARY']]) {
  await t.test(error,()=>fixture(async f=>{
   const {invoke}=await cliFixture(f,body,'src/backend-request.js');
   const init=invoke({action:'init',uidValidity:'777',afterUid:0});
   assert.equal(init.status,0,init.stderr || init.stdout);
   const refused=invoke({action:'next'});
   assert.equal(refused.status,1,refused.error?.message ?? refused.stderr);
   assert.deepEqual(JSON.parse(refused.stdout),{error});
   const result=invoke({action:'status'});
   assert.equal(result.status,0,result.stderr || result.stdout);
   const status=JSON.parse(result.stdout);
   assert.equal(status.cursor.afterUid,0);
   assert.equal(status.pending.phase,'ready');
  }));
 }
});

test('monitor next returns its locked decision when not-sent reconciles the delivery concurrently',()=>fixture(async f=>{
 const {invoke,launches}=await cliFixture(f,'missing-text');
 const result=(input,preload)=>{
  const r=invoke(input,preload);
  assert.equal(r.status,0,r.error?.message || r.stderr || r.stdout);
  return JSON.parse(r.stdout);
 };
 assert.equal(result({action:'init',uidValidity:'777',afterUid:0}).status,'INITIALIZED_EXPLICIT_BOUNDARY');
 const first=result({action:'next'});
 assert.equal(first.status,'MESSAGE_READY');
 assert.equal(result({action:'reserve',deliveryId:first.deliveryId}).status,'SEND_RESERVED');

 const preload=path.join(f.dir,'reconcile-at-unlock.mjs');
 const reconcile={action:'not-sent',deliveryId:first.deliveryId,evidence:'definitive_rejection'};
 await writeFile(preload,`
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';

const unlink=fs.unlink;
fs.unlink=async (...args)=>{
 await unlink(...args);
 if (args[0]!==${JSON.stringify(f.file+'.lock')}) return;
 fs.unlink=unlink;
 syncBuiltinESMExports();
 const r=spawnSync(process.execPath,['src/workflow-command.js'],{
  input:${JSON.stringify(JSON.stringify(reconcile))},encoding:'utf8',timeout:5000
 });
 assert.equal(r.status,0,r.error?.message || r.stderr || r.stdout);
 assert.equal(JSON.parse(r.stdout).status,'RETRY_READY_CONFIRMED_NOT_SENT');
};
syncBuiltinESMExports();
`,{mode:0o600});

 assert.deepEqual(result({action:'next'},preload),{
  status:'DELIVERY_RECONCILIATION_REQUIRED',deliveryId:first.deliveryId
 });
 assert.equal(await readFile(launches,'utf8'),'started\n');
 const retry=result({action:'next'});
 assert.equal(retry.status,'MESSAGE_READY');
 assert.equal(retry.deliveryId,first.deliveryId);
 assert.equal(await readFile(launches,'utf8'),'started\nstarted\n');
}));
test('catch-up adapter passes the backend refusal code through',()=>served(createCatchupServer(backendMail({page:async()=>{throw Object.assign(Error('private detail'),{code:'STALE_UID'});}})),transport=>
 assert.rejects(withCatchupAdapter(mail=>mail.page({uidValidity:'777',afterUid:0,upperUid:0},{refreshSnapshot:true}),transport),{message:'STALE_UID'})));
test('catch-up adapter rejects a page or body outside the backend output contract',async()=>{
 await served(contractServer({fetchResult:()=>({content:[{type:'text',text:'{}'}],structuredContent:{configDigest:CONFIG_DIGEST}})}),transport=>withCatchupAdapter(async mail=>{
  await assert.rejects(mail.page({uidValidity:'777',afterUid:0,upperUid:0},{refreshSnapshot:true}),{message:'OUTPUT_REJECTED'});
  await assert.rejects(mail.windowBody({uid:1,uidValidity:'777',window:window1}),{message:'OUTPUT_REJECTED'});
 },transport));
});
test('catch-up adapter rejects a page that fails the backend output contract outright',()=>served(contractServer({page:{configDigest:CONFIG_DIGEST,messages:'not a list'}}),transport=>
 assert.rejects(withCatchupAdapter(mail=>mail.page({uidValidity:'777',afterUid:0,upperUid:0},{refreshSnapshot:true}),transport),{message:'OUTPUT_REJECTED'})));
test('catch-up adapter reports a malformed backend refusal as unavailable',()=>served(contractServer({fetchResult:()=>({isError:true,content:[{type:'text',text:'not json'}]})}),transport=>
 assert.rejects(withCatchupAdapter(mail=>mail.windowBody({uid:1,uidValidity:'777',window:window1}),transport),{message:'MCP_UNAVAILABLE'})));
test('Mailbox catchup page operations reuse one authentication and EXAMINE locks',async()=>{
 let connects=0;const c=new EventEmitter();Object.assign(c,{connect:async()=>connects++,close:()=>{},mailbox:{uidValidity:777n,uidNext:3,readOnly:true},getMailboxLock:async(_b,o)=>{assert.equal(o.readOnly,true);return {release(){}};},fetchAll:async()=>[]});
 const connection=openInboxConnection({config:()=>({host:'imap.example.invalid',user:'primary',pass:'synthetic'}),clientFactory:()=>c}),mail=catchupRead(connection);
 await mail.page({uidValidity:'777',afterUid:0,upperUid:2});await mail.page({uidValidity:'777',afterUid:2,upperUid:2});assert.equal(connects,1);connection.close();
});
test('acceptance checkpoint failure leaves uncertain send blocked; retry acknowledgement does not resend',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(1);const n=await f.call({action:'next'});await f.call({action:'reserve',deliveryId:n.deliveryId});
 const original=await readFile(f.file,'utf8');
 await assert.rejects(workflow({action:'accepted',deliveryId:n.deliveryId,acceptanceRef:'ref'},{store:async action=>action(JSON.parse(original),async()=>{throw Error('DISK_FAILURE');})}),{message:'DISK_FAILURE'});
 assert.equal(await readFile(f.file,'utf8'),original);assert.equal((await f.call({action:'next'})).status,'DELIVERY_RECONCILIATION_REQUIRED');
 await f.call({action:'accepted',deliveryId:n.deliveryId,acceptanceRef:'ref'});assert.equal((await f.call({action:'next'})).status,'CAUGHT_UP');
}));
test('sparse UID gaps checkpoint in bounded pages; later arrivals wait for next fixed snapshot',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(405);const original=f.mail.page;
 f.mail.page=async(...args)=>{const r=await original(...args);r.messages=r.messages.filter(m=>m.uid>400);return r;};
 const n=await f.call({action:'next'});assert.equal(n.body.uid,401);f.add(3);
 for(let uid=401;uid<=405;uid++){const next=await f.call({action:'next'});assert.equal(next.body.uid,uid);await f.call({action:'skip',deliveryId:next.deliveryId});}
 assert.equal((await f.call({action:'next'})).body.uid,406);
}));
test('rejects an invalid UID window before checkpointing',async t=>{
 for(const [name,upperUid,uid] of [['oversized window',201,1],['fractional UID',200,1.5]]){
  await t.test(name,()=>fixture(async f=>{
   await f.call({action:'init',uidValidity:'777',afterUid:0});
   const before=await readFile(f.file);
   f.mail.page=async()=>({
    uidValidity:'777',messages:[{...summary,uid}],
    window:{uidValidity:'777',afterUid:0,upperUid},
    nextCursor:{uidValidity:'777',afterUid:upperUid,upperUid},hasMore:false
   });
   await assert.rejects(f.call({action:'next'}),{message:'CURSOR_REJECTED'});
   assert.deepEqual(await readFile(f.file),before);
  }));
 }
});
test('rejects a changed upper UID in an active snapshot and keeps the previous page',async t=>{
 for(const upperUid of [404,406]){
  await t.test(`reported upper UID ${upperUid}`,()=>fixture(async f=>{
   await f.call({action:'init',uidValidity:'777',afterUid:0});
   f.add(405);
   const page=f.mail.page;
   let previous;
   f.mail.page=async(cursor,options)=>{
    const result=await page(cursor,options);
    result.messages=[];
    if(cursor.afterUid===200){
     previous=await readFile(f.file,'utf8');
     result.nextCursor.upperUid=upperUid;
    }
    return result;
   };

   await assert.rejects(f.call({action:'next'}),{message:'CURSOR_REJECTED'});
   assert.equal(JSON.parse(previous).cursor.afterUid,200);
   assert.equal(JSON.parse(previous).cursor.upperUid,405);
   assert.equal(await readFile(f.file,'utf8'),previous);
  }));
 }
});
test('rejects a page whose hasMore disagrees with its cursor before saving',async t=>{
 for(const [end,hasMore] of [[1,false],[2,true]]){
  await t.test(`page ends at ${end} of 2 with hasMore=${hasMore}`,()=>fixture(async f=>{
   await f.call({action:'init',uidValidity:'777',afterUid:0});
   f.add(2);
   const before=await readFile(f.file,'utf8');
   const page=f.mail.page;
   f.mail.page=async(cursor,options)=>{
    const result=await page(cursor,options);
    if(cursor.afterUid===0){
     result.window.upperUid=end;
     result.nextCursor.afterUid=end;
     result.hasMore=hasMore;
     result.messages=end===1?result.messages.slice(0,1):[];
    }
    return result;
   };

   await assert.rejects(f.call({action:'next'}),{message:'CURSOR_REJECTED'});
   const expected=JSON.parse(before);
  expected.cursor.upperUid=2;
  assert.deepEqual(JSON.parse(await readFile(f.file)),expected);
  }));
 }
});
test('rejects an unfinished page without cursor progress',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 f.add(2);
 const before=await readFile(f.file,'utf8');
 const page=f.mail.page;
 f.mail.page=async(cursor,options)=>{
  const result=await page(cursor,options);
  result.window.upperUid=cursor.afterUid;
  result.nextCursor.afterUid=cursor.afterUid;
  result.messages=[];
  result.hasMore=true;
  return result;
 };

 await assert.rejects(f.call({action:'next'}),{message:'CURSOR_REJECTED'});
 assert.equal(f.calls.length,1);
 const expected=JSON.parse(before);
  expected.cursor.upperUid=2;
  assert.deepEqual(JSON.parse(await readFile(f.file)),expected);
}));
test('accepts an empty completed snapshot without moving the cursor',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 assert.deepEqual(await f.call({action:'next'}),{
  status:'CAUGHT_UP',
  cursor:{uidValidity:'777',afterUid:0,upperUid:0}
 });
}));
test('schema rejects stored content and foreign account',()=>{
 assert.equal(mailboxStateSchema.safeParse({...initialMailboxState(),body:'private'}).success,false);
 assert.equal(mailboxStateSchema.safeParse({...initialMailboxState(),account:'other'}).success,false);
});
test('reconciliation-only parent action does not start MCP or authenticate',async()=>{
 const [a]=InMemoryTransport.createLinkedPair();let started=false;a.start=async()=>{started=true;throw Error('must not start');};
 const result=await withCatchupAdapter(async()=>({status:'DELIVERY_RECONCILIATION_REQUIRED'}),()=>a);
 assert.equal(result.status,'DELIVERY_RECONCILIATION_REQUIRED');assert.equal(started,false);
});
test('2026-01-01 UTC midnight is inclusive and uses receipt time, never sender Date',async()=>{
 const dates=[new Date('2025-12-31T23:59:59.999Z'),new Date('2026-01-01T00:00:00.000Z'),new Date('2026-01-01T00:00:00.000Z')];
 const c=new EventEmitter(),headers=[];
 Object.assign(c,{connect:async()=>{},close:()=>{},mailbox:{uidValidity:777n,uidNext:4,readOnly:true},getMailboxLock:async()=>({release(){}}),fetchAll:async(range,q)=>{
 if(!q.envelope){assert.equal(q.internalDate,true);return dates.map((internalDate,i)=>({uid:i+1,internalDate}));}
 headers.push(range);return [2,3].map(uid=>({uid,internalDate:dates[uid-1],envelope:{date:new Date('2000-01-01')},flags:new Set()}));}});
 const connection=openInboxConnection({config:()=>({host:'imap.example.invalid',user:'primary',pass:'synthetic'}),clientFactory:()=>c});
 const result=await catchupRead(connection).page({uidValidity:'777',afterUid:0,upperUid:0},{refreshSnapshot:true});
 assert.deepEqual(headers,['2,3']);assert.deepEqual(result.messages.map(m=>m.uid),[2,3]);assert.equal(result.messages[0].receivedAt,'2026-01-01T00:00:00.000Z');connection.close();
});
test('workflow persists fixed UTC boundary, skips older receipt before body and rejects alternative UID baseline',()=>fixture(async f=>{
 await assert.rejects(f.call({action:'init',uidValidity:'777',afterUid:8}));
 await f.call({action:'init',uidValidity:'777',afterUid:0});f.add(2);const original=f.mail.page;
 f.mail.page=async(...args)=>{const r=await original(...args);for(const m of r.messages)m.receivedAt=m.uid===1?'2025-12-31T23:59:59.999Z':'2026-01-01T00:00:00.000Z';return r;};
 assert.equal((await f.call({action:'next'})).body.uid,2);
 assert.deepEqual((await f.call({action:'status'})).startBoundary,{date:'2026-01-01',timeZone:'Etc/UTC',utc:'2026-01-01T00:00:00.000Z'});
}));

test('next remembers the maximum UIDNEXT before retrying a ready message',()=>fixture(async f=>{
 await f.call({action:'init',uidValidity:'777',afterUid:0});
 f.add(100);
 const ready=await f.call({action:'next'});
 f.add(49);
 assert.equal((await f.call({action:'next'})).deliveryId,ready.deliveryId);
 const before=await readFile(f.file);
 assert.equal(JSON.parse(before).cursor.upperUid,149);
 f.add(-20);
 f.mail.windowBody=assert.fail;
 await assert.rejects(f.call({action:'next'}),/CURSOR_REJECTED/);
 assert.deepEqual(await readFile(f.file),before);
}));

test('snapshot refresh rejects a retreat from the initial inspection',()=>served(
 createCatchupServer(backendMail({inspect:async()=>({...inspectOutput,uidNext:150})})),
 transport=>assert.rejects(withCatchupAdapter(mail=>mail.page({uidValidity:'777',afterUid:0,upperUid:0},
  {refreshSnapshot:true}),transport),{message:'CURSOR_REJECTED'})));

test('a failed first page retains the observed frontier without processing any mail',()=>fixture(async f=>{
 f.add(100);
 await f.call({action:'activate'});
 f.add(49);
 f.mail.page=async()=>{throw Error('IMAP_UNAVAILABLE');};
 await assert.rejects(f.call({action:'next'}),/IMAP_UNAVAILABLE/);
 assert.deepEqual(JSON.parse(await readFile(f.file)).cursor,{uidValidity:'777',afterUid:100,upperUid:149});
 f.add(-20);
 await assert.rejects(f.call({action:'next'}),/CURSOR_REJECTED/);
}));
