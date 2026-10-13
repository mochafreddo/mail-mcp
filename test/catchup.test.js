import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CatchupMail, PAGE_UID_SPAN } from '../src/catchup-mail.js';
import { createCatchupServer } from '../src/catchup-server.js';
import { emptyState,baselineAccount,catchupAccount,reconcilePending,stateSchema } from '../src/catchup-state.js';
import { withStateStore } from '../src/state-store.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { callMailTool } from '../src/catchup-client.js';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
const account='primary',second='secondary';
function fixture() {
  const data=[];let validity='777',upper=0;const calls=[];
  const c=new EventEmitter();Object.assign(c,{connect:async()=>{},close:()=>{},getMailboxLock:async(_box,options)=>{assert.equal(options.readOnly,true);return {release(){}};},
    get mailbox(){return {uidValidity:BigInt(validity),uidNext:upper+1,readOnly:true};},
    fetchAll:async(range,q,options)=>{calls.push(range);assert.equal(options.uid,true);const [a,b]=range.split(':').map(Number);assert.ok(b-a<PAGE_UID_SPAN);return data.filter(m=>m.uid>=a&&m.uid<=b).map(m=>({...m,envelope:{messageId:m.messageId,date:new Date('2026-10-12'),from:[]},flags:new Set()}));}
  });
  // Object.assign materializes getters, so keep fresh mailbox snapshot per access.
  Object.defineProperty(c,'mailbox',{get:()=>({uidValidity:BigInt(validity),uidNext:upper+1,readOnly:true})});
  const mail=new CatchupMail({config:()=>({host:'imap.example.invalid',user:account,pass:'synthetic',allowedMailboxes:['INBOX']}),clientFactory:()=>c});
  mail.windowBody=async i=>({uid:i.uid,uidValidity:i.uidValidity,text:'synthetic private body',readStatePreserved:true});
  return {mail,calls,add:(n)=>{for(let i=0;i<n;i++){upper++;data.push({uid:upper,size:42,messageId:`<${upper}@example.invalid>`});}},reset:()=>{validity='888';},data};
}
const saveFor=state=>async candidate=>{stateSchema.parse(candidate);};
test('first baseline excludes history, catches >5 mail and long offline spans with bounded UID pages',async()=>{
  const f=fixture();f.add(20);const state=emptyState();const save=saveFor(state);
  await baselineAccount(state,account,f.mail,save);assert.equal(state.accounts[account].cursor.afterUid,20);assert.equal(f.calls.length,0);
  f.add(607);const delivered=[];
  const result=await catchupAccount(state,account,f.mail,{save,processMessage:async()=>true,deliver:async v=>{delivered.push(v.deliveryId);return true;}});
  assert.equal(result.processed,607);assert.equal(new Set(delivered).size,607);assert.equal(result.hasMore,false);assert.equal(result.cursor.afterUid,627);
  assert.equal(f.calls.length,4);assert.doesNotMatch(JSON.stringify(state),/synthetic|private body|subject|from|example/);
});
test('UIDVALIDITY change never advances or silently re-baselines',async()=>{
  const f=fixture(),state=emptyState(),save=saveFor(state);await baselineAccount(state,account,f.mail,save);f.add(12);f.reset();const before=structuredClone(state);
  await assert.rejects(catchupAccount(state,account,f.mail,{save,processMessage:async()=>false,deliver:async()=>{}}),{code:'UIDVALIDITY_RESET_REQUIRED'});assert.deepEqual(state,before);
});
test('partial body failure retries remaining mail without skipping or duplicating acknowledged notices',async()=>{
  const f=fixture(),state=emptyState(),save=saveFor(state);await baselineAccount(state,account,f.mail,save);f.add(12);
  const notices=[];let fail=true;const normal=f.mail.windowBody;
  f.mail.windowBody=async i=>{if(i.uid===7&&fail)throw Error('synthetic failure');return normal(i);};
  const options={save,processMessage:async()=>true,deliver:async v=>{notices.push(v.deliveryId);return true;}};
  await assert.rejects(catchupAccount(state,account,f.mail,options));assert.equal(state.accounts[account].cursor.afterUid,6);assert.equal(notices.length,6);
  fail=false;await catchupAccount(state,account,f.mail,options);assert.equal(state.accounts[account].cursor.afterUid,12);assert.equal(notices.length,12);assert.equal(new Set(notices).size,12);
});
test('ambiguous delivery fails closed; reconcile ack IDs before processing resumes',async()=>{
  const f=fixture(),state=emptyState(),save=saveFor(state);await baselineAccount(state,account,f.mail,save);f.add(3);
  await assert.rejects(catchupAccount(state,account,f.mail,{save,processMessage:async()=>true,deliver:async()=>{throw Error('ack lost');}}));
  assert.equal(state.accounts[account].cursor.afterUid,0);assert.equal(state.accounts[account].pending[0].uid,1);
  await assert.rejects(catchupAccount(state,account,f.mail,{save,processMessage:async()=>false,deliver:async()=>assert.fail()}),{message:'DELIVERY_RECONCILIATION_REQUIRED'});
  await reconcilePending(state,account,async()=>true,save);assert.equal(state.accounts[account].cursor.afterUid,1);
  await catchupAccount(state,account,f.mail,{save,processMessage:async()=>false,deliver:async()=>assert.fail()});assert.equal(state.accounts[account].cursor.afterUid,3);
});
test('same exact Message-ID+metadata across accounts dedups; changed metadata and missing ID do not',async()=>{
  const a=fixture(),b=fixture(),state=emptyState(),save=saveFor(state);await baselineAccount(state,account,a.mail,save);await baselineAccount(state,second,b.mail,save);
  a.add(3);b.add(3);b.data[1].size=99;a.data[2].messageId=null;b.data[2].messageId=null;
  let n=0;const options={save,processMessage:async()=>true,deliver:async()=>{n++;return true;}};await catchupAccount(state,account,a.mail,options);await catchupAccount(state,second,b.mail,options);
  assert.equal(n,5);assert.equal(state.accounts[account].cursor.afterUid,3);assert.equal(state.accounts[second].cursor.afterUid,3);
});
test('fixed snapshot defers new arrivals, sparse UID ranges advance gaps, per-run page cap reports remaining work',async()=>{
  const f=fixture(),state=emptyState(),save=saveFor(state);await baselineAccount(state,account,f.mail,save);f.add(405);f.data.splice(0,200);
  const first=await catchupAccount(state,account,f.mail,{save,maxPages:1,processMessage:async()=>false,deliver:async()=>assert.fail()});assert.equal(first.hasMore,true);assert.equal(first.cursor.afterUid,200);
  f.add(4);await catchupAccount(state,account,f.mail,{save,processMessage:async()=>false,deliver:async()=>assert.fail()});assert.equal(state.accounts[account].cursor.afterUid,405);
  await catchupAccount(state,account,f.mail,{save,processMessage:async()=>false,deliver:async()=>assert.fail()});assert.equal(state.accounts[account].cursor.afterUid,409);
});
test('standard MCP exposes baseline and catch-up with exactly three read-only tools',async()=>{
  const f=fixture(),[a,b]=InMemoryTransport.createLinkedPair(),server=createCatchupServer(f.mail,account),client=new Client({name:'mock',version:'1'});await server.connect(b);await client.connect(a);
  assert.equal((await client.listTools()).tools.length,3);
  const initial=(await client.callTool({name:'mail_list',arguments:{account,baseline:true}})).structuredContent;f.add(9);
  const page=(await client.callTool({name:'mail_list',arguments:{account,cursor:initial.cursor,refreshSnapshot:true}})).structuredContent;
  assert.equal(page.messages.length,9);assert.equal(page.nextCursor.afterUid,9);
  assert.equal((await client.callTool({name:'mail_list',arguments:{account:second,baseline:true}})).isError,true);
  await client.close();await server.close();
});
test('atomic state store persists only strict IDs, rejects content and concurrent writer',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'mail-state-')),file=path.join(dir,'state.json');
  try {await withStateStore(async(state,save)=>{
    await assert.rejects(withStateStore(async()=>{},file),{message:'STATE_LOCKED'});
    const f=fixture();await baselineAccount(state,account,f.mail,save);
    await assert.rejects(save({...state,body:'private'}));
  },file);const persisted=await readFile(file,'utf8');assert.doesNotMatch(persisted,/private|body|password|subject/);await withStateStore(async s=>assert.equal(s.accounts[account].cursor.afterUid,0),file);
  }finally{await rm(dir,{recursive:true});}
});
test('checkpoint write failure never advances memory cursor and forged ranges/budgets are rejected',async()=>{
  const f=fixture(),state=emptyState(),save=saveFor(state);await baselineAccount(state,account,f.mail,save);f.add(8);
  await assert.rejects(catchupAccount(state,account,f.mail,{save:async()=>{throw Error('disk failed');},processMessage:async()=>false,deliver:async()=>assert.fail()}));assert.equal(state.accounts[account].cursor.afterUid,0);
  await assert.rejects(f.mail.page({uidValidity:'777',afterUid:0,upperUid:8},{refreshSnapshot:true}),{code:'CURSOR_REJECTED'});
  await assert.rejects(catchupAccount(state,account,f.mail,{save,maxPages:21,processMessage:async()=>false,deliver:async()=>assert.fail()}),{message:'PAGE_BUDGET_REJECTED'});
});
test('candidate client exchanges baseline and >5 UID page over real child stdio MCP',async()=>{
  const factory=()=>new StdioClientTransport({command:process.execPath,args:['test/fixtures/catchup-mock.js'],env:{PATH:'/usr/bin:/bin'},stderr:'pipe'});
  const initial=await callMailTool({name:'mail_list',arguments:{account,baseline:true}},factory);
  const page=await callMailTool({name:'mail_list',arguments:{account,cursor:initial.structuredContent.cursor,refreshSnapshot:true}},factory);
  assert.equal(page.structuredContent.messages.length,8);assert.equal(page.structuredContent.nextCursor.afterUid,18);
});
test('default client rejects an account label different from the configured process before startup',async()=>{
  const previous=process.env.MAIL_MCP_ACCOUNT;process.env.MAIL_MCP_ACCOUNT='primary';
  try {await assert.rejects(callMailTool({name:'mail_list',arguments:{account:'secondary'}}),{message:'ACCOUNT_REJECTED'});}
  finally {if(previous===undefined) delete process.env.MAIL_MCP_ACCOUNT;else process.env.MAIL_MCP_ACCOUNT=previous;}
});
