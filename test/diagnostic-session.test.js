import test from 'node:test';import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';import { Readable } from 'node:stream';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SingleSessionMail } from '../src/session-mail.js';
import { createDiagnosticServer } from '../src/diagnostic-index.js';
import { verifyDiagnostic } from '../src/diagnostic-client.js';
const account='primary';
function fixture(fail=false) {
  let connects=0,reservations=0;const client=new EventEmitter();
  Object.assign(client,{connect:async()=>{connects++;if(fail)throw {authenticationFailed:true,serverResponseCode:'AUTHORIZATIONFAILED',responseStatus:'NO',response:'synthetic credential and account'};},close(){},
    mailbox:{exists:1,uidValidity:777n,readOnly:true},getMailboxLock:async(_b,o)=>{assert.equal(o.readOnly,true);return {release(){}};},
    fetchAll:async()=>[{uid:1,flags:new Set(),envelope:{subject:'synthetic private subject'}}],
    fetchOne:async uid=>({uid,flags:new Set(),envelope:{subject:'synthetic private subject'},bodyStructure:{type:'text/plain',part:'1'}}),
    download:async()=>({meta:{contentType:'text/plain'},content:Readable.from([Buffer.from('synthetic private body')])})});
  const mail=new SingleSessionMail({account,config:()=>({host:'imap.example.invalid',user:account,pass:'synthetic',allowedMailboxes:['INBOX']}),
    clientFactory:()=>client,reserveAttempt:async()=>{reservations++;}});
  return {mail,counts:()=>({connects,reservations})};
}
test('same MCP transport lists and PEEK-fetches with exactly one IMAP auth attempt, status only',async()=>{
  const f=fixture(),[a,b]=InMemoryTransport.createLinkedPair(),server=createDiagnosticServer(f.mail,account);await server.connect(b);
  const result=await verifyDiagnostic(account,()=>a);
  assert.equal(result.status,'MCP_READONLY_OK');assert.equal(result.readStatePreserved,true);assert.equal(result.authAttempts,1);
  assert.deepEqual(f.counts(),{connects:1,reservations:1});assert.doesNotMatch(JSON.stringify(result),/synthetic|subject|private body|password/);
  f.mail.close();await server.close();
});
test('server auth refusal keeps safe code and never reconnects even if another operation is called',async()=>{
  const f=fixture(true);await assert.rejects(f.mail.latest(1),{code:'AUTH_FAILED'});
  await assert.rejects(f.mail.latest(1),{code:'AUTH_FAILED'});assert.deepEqual(f.counts(),{connects:1,reservations:1});
  assert.deepEqual(f.mail.diagnostic,{error:'AUTH_FAILED',serverResponseCode:'AUTHORIZATIONFAILED',responseCodeClass:'ALLOWLISTED',taggedStatus:'NO',authMethod:'NOT_OBSERVED',authCommandCount:0});
  assert.doesNotMatch(JSON.stringify(f.mail.diagnostic),/synthetic|credential|account/);
});
test('spent attempt budget prevents connect and fails safely',async()=>{
  const f=fixture();f.mail.reserveAttempt=async()=>{const {MailError}=await import('../src/mail.js');throw new MailError('AUTH_ATTEMPT_ALREADY_RESERVED');};
  await assert.rejects(f.mail.latest(1),{code:'AUTH_ATTEMPT_ALREADY_RESERVED'});assert.equal(f.counts().connects,0);assert.equal(f.mail.attempts,0);
});
test('safe native OSStatus is preserved while unstructured diagnostics are ignored',async()=>{
  const result=await verifyDiagnostic(account,()=>new StdioClientTransport({command:process.execPath,
    args:['-e','console.error(JSON.stringify({error:"KEYCHAIN_AUTH_FAILED",osStatus:-25293,stage:"READ_APPROVED_ITEM"}));process.exit(1)'],env:{PATH:'/usr/bin:/bin'},stderr:'pipe'}));
  assert.deepEqual(result.keychain,{error:'KEYCHAIN_AUTH_FAILED',osStatus:-25293,stage:'READ_APPROVED_ITEM'});
});

test('second authentication command is blocked before dispatch and logging stays disabled',async()=>{
 let dispatched=0,closed=0;const client=new EventEmitter();
 Object.assign(client,{exec:async()=>{dispatched++;},connect:async()=>{await client.exec('AUTHENTICATE',[{value:'PLAIN'}]);await client.exec('LOGIN',[]);},close:()=>{closed++;}});
 const mail=new SingleSessionMail({account:'synthetic@example.invalid',config:()=>({host:'example.invalid',user:'synthetic@example.invalid',pass:'synthetic',allowedMailboxes:['INBOX']}),reserveAttempt:async()=>{},clientFactory:options=>{
 assert.equal(options.logger,false);assert.equal(options.logRaw,false);assert.notEqual(options.emitLogs,true);return client;
 }});
 await assert.rejects(mail.latest(1),{code:'AUTH_ATTEMPT_ALREADY_RESERVED'});assert.equal(dispatched,1);assert.equal(mail.authCommandCount,1);assert.equal(mail.authMethod,'PLAIN');
 await assert.rejects(mail.latest(1),{code:'AUTH_ATTEMPT_ALREADY_RESERVED'});assert.equal(dispatched,1);mail.close();assert.ok(closed>0);
});
test('invalid NUL credential fails before budget reservation, client creation or connection',async()=>{
 let touched=0;const mail=new SingleSessionMail({account:'synthetic@example.invalid',config:()=>({host:'example.invalid',user:'synthetic',pass:'synthetic\0invalid'}),clientFactory:()=>{touched++;throw Error('must not create');},reserveAttempt:async()=>{touched++;}});
 await assert.rejects(mail.latest(1),{code:'CONFIG_REJECTED'});assert.equal(touched,0);assert.equal(mail.authCommandCount,0);
});

test('missing pinned-library hook blocks a real client before reservation or connect',async()=>{
 const {ImapFlow}=await import('imapflow');let reservations=0,connections=0;
 const mail=new SingleSessionMail({account:'synthetic@example.invalid',config:()=>({host:'example.invalid',user:'synthetic',pass:'synthetic'}),reserveAttempt:async()=>{reservations++;},clientFactory:o=>{
 const c=new ImapFlow(o);Object.defineProperty(c,'exec',{value:undefined});c.connect=async()=>{connections++;};return c;
 }});
 await assert.rejects(mail.latest(1),{code:'AUTH_OBSERVER_UNAVAILABLE'});assert.equal(reservations,0);assert.equal(connections,0);assert.equal(mail.authCommandCount,0);
});

test('generic diagnostic client requires an explicit transport and rejects a foreign account before factory access',async()=>{
 await assert.rejects(verifyDiagnostic(account),{message:'DIAGNOSTIC_TRANSPORT_REQUIRED'});
 let touched=0;await assert.rejects(verifyDiagnostic('other',()=>{touched++;throw Error('must not connect');}),{message:'ACCOUNT_REJECTED'});assert.equal(touched,0);
});
