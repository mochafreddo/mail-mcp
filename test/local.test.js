import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { LocalMail, textPart, LOCAL_BODY_BYTES } from '../src/local-mail.js';
import { executeLocal } from '../src/local-client.js';

function fixture({changed=false,empty=false,noText=false}={}) {
  const calls=[]; const c=new EventEmitter();
  Object.assign(c,{
    mailbox:{exists:empty?0:100,uidValidity:777n,readOnly:true},connect:async()=>{},close:()=>calls.push(['close']),
    getMailboxLock:async(path,opts)=>{assert.equal(path,'INBOX');assert.equal(opts.readOnly,true);return {release:()=>{}};},
    fetchAll:async(range,q,opts)=>{calls.push(['fetchAll',range,q,opts]);return [98,99,100].map(uid=>({uid,size:999,flags:new Set(),envelope:{subject:'private subject',from:[{address:'private@example.invalid'}]}}));},
    fetchOne:async(uid,q,opts)=>{
      calls.push(['fetchOne',uid,q,opts]);
      return {uid,size:999,flags:new Set(changed&&!q.bodyStructure?['\\Seen']:[]),envelope:{subject:'private subject'},bodyStructure:
        noText?{type:'application/pdf',part:'1',disposition:'attachment'}:{type:'multipart/mixed',childNodes:[{type:'text/plain',part:'1'},{type:'application/pdf',part:'2',disposition:'attachment',dispositionParameters:{filename:'private.pdf'}}]}};
    },
    download:async(uid,part,opts)=>{calls.push(['download',uid,part,opts]);return {meta:{contentType:'text/plain'},content:Readable.from([Buffer.from('private body')])};},
    search:async(q,opts)=>{calls.push(['search',q,opts]);return [100];}
  });
  for(const name of ['append','messageDelete','messageFlagsAdd','messageMove','mailboxClose']) c[name]=()=>assert.fail('no writes');
  const mail=new LocalMail({config:()=>({host:'imap.example.invalid',user:'primary',pass:'synthetic',allowedMailboxes:['INBOX']}),clientFactory:()=>c});
  return {mail,calls};
}
test('local validation limits sequence window and returns status only; no attachments fetched',async()=>{
  const {mail,calls}=fixture(); const result=await mail.check();
  assert.equal(result.status,'LOCAL_MAIL_READONLY_OK');assert.equal(result.readStatePreserved,true);assert.equal(result.listedCount,3);
  assert.doesNotMatch(JSON.stringify(result),/private|subject|address|filename/);
  assert.deepEqual(calls.find(c=>c[0]==='fetchAll').slice(1),['98:100',{envelope:true,flags:true,size:true},{uid:false}]);
  assert.deepEqual(calls.find(c=>c[0]==='download').slice(1),[100,'1',{uid:true,maxBytes:LOCAL_BODY_BYTES}]);
  assert.equal(calls.some(c=>c[0]==='search'),false);
  assert.equal(calls.filter(c=>c[0]==='fetchOne').length,2);
});
test('local status distinguishes empty inbox, no text body, and changed read flag',async()=>{
  assert.equal((await fixture({empty:true}).mail.check()).status,'LOCAL_LIST_EMPTY');
  assert.equal((await fixture({noText:true}).mail.check()).status,'LOCAL_LIST_OK_NO_TEXT_BODY');
  await assert.rejects(fixture({changed:true}).mail.check(),{code:'READ_STATE_CHANGED'});
});
test('local search is restricted to recent UIDs and body requests reject older/stale IDs',async()=>{
  const {mail,calls}=fixture();
  const result=await executeLocal({op:'search',filters:{unread:true},limit:3},mail);
  assert.deepEqual(result.messages.map(m=>m.uid),[100]);
  assert.deepEqual(calls.find(c=>c[0]==='search').slice(1),[{uid:'100,99,98',seen:false},{uid:true}]);
  await assert.rejects(executeLocal({op:'fetch',uid:1,uidValidity:'777'},mail),{code:'OUTSIDE_RECENT_WINDOW'});
  await assert.rejects(executeLocal({op:'fetch',uid:100,uidValidity:'778'},mail),{code:'STALE_UID'});
  const body=await executeLocal({op:'fetch',uid:100,uidValidity:'777'},mail);assert.equal(body.text,'private body');assert.equal(body.readStatePreserved,true);
});
test('local request rejects credential/host/mailbox injection and wide windows before mail access',async()=>{
  const mail=new Proxy({}, {get:()=>assert.fail('no access')});
  for(const request of [{op:'list',limit:6},{op:'list',host:'other'},{op:'list',password:'synthetic'},{op:'fetch',uid:0,uidValidity:'777'},{op:'search',filters:{raw:'ALL'}},{op:'list',mailbox:'Other'}]) await assert.rejects(executeLocal(request,mail));
});
test('brief returns one message excerpt and minimal metadata without raw body/addresses',async()=>{
  const {mail}=fixture();
  const result=await executeLocal({op:'brief'},mail);
  assert.equal(result.status,'LOCAL_BRIEF_OK');assert.equal(result.readStatePreserved,true);
  assert.equal(result.text,undefined);assert.equal(result.to,undefined);assert.equal(result.from,undefined);
  assert.ok(result.bodyExcerptRedacted.length<=350);
});
test('text part selector skips named/attached and forwarded content, prefers inline plain text',()=>{
  assert.equal(textPart({type:'multipart/mixed',childNodes:[{type:'text/plain',part:'1',parameters:{name:'file.txt'}},{type:'message/rfc822',part:'2',childNodes:[{type:'text/plain',part:'2.1'}]},{type:'text/html',part:'3'},{type:'text/plain',part:'4'}]}).selected.part,'4');
  assert.equal(textPart({type:'text/plain'}).selected.part,'1');
});
test('local CLI has fixed safe errors without credentials or raw request echo',()=>{
  const check=spawnSync(process.execPath,['src/local-client.js','check'],{encoding:'utf8',env:{PATH:process.env.PATH}});
  assert.equal(check.status,1);assert.equal(JSON.parse(check.stdout).error,'CONFIG_REQUIRED');assert.equal(check.stderr,'');
  const bad=spawnSync(process.execPath,['src/local-client.js','request'],{encoding:'utf8',input:'{"op":"list","password":"synthetic-hidden"}',env:{PATH:process.env.PATH}});
  assert.equal(bad.status,1);assert.equal(JSON.parse(bad.stdout).error,'LOCAL_INPUT_REJECTED');assert.doesNotMatch(bad.stdout+bad.stderr,/synthetic-hidden/);
});
