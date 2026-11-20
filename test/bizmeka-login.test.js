import {test} from 'node:test';
import assert from 'node:assert/strict';
import {imapOptions} from '../src/typed/mail.ts';
test('Bizmeka uses IMAP LOGIN without affecting other provider selection',()=>{
 const config={host:'ezmail.bizmeka.com',user:'example@example.invalid',pass:'synthetic',allowedMailboxes:['INBOX']};
 const b=imapOptions(config);assert.equal(b.auth.loginMethod,'LOGIN');assert.equal(b.port,993);assert.equal(b.secure,true);assert.equal(b.tls.rejectUnauthorized,true);assert.equal(b.logger,false);assert.equal(b.logRaw,false);
 const d=imapOptions({...config,host:'imap.daouoffice.com'});assert.equal(Object.hasOwn(d.auth,'loginMethod'),false);
});

import {EventEmitter} from 'node:events';
import {SingleSessionMail} from '../src/typed/session-mail.ts';

function sessionFixture({connect=async()=>{},lock=async()=>({release(){}})}={}){
 const client=new EventEmitter();let dispatches=0;
 Object.assign(client,{exec(){dispatches++;},connect,getMailboxLock:lock,close(){},mailbox:{readOnly:true}});
 const mail=new SingleSessionMail({account:'example@example.invalid',config:()=>({host:'ezmail.bizmeka.com',user:'example@example.invalid',pass:'synthetic',allowedMailboxes:['INBOX']}),clientFactory:()=>client});
 return {mail,client,dispatches:()=>dispatches};
}

test('closed session cannot start a connection',async()=>{
 let connects=0;const {mail}=sessionFixture({connect:async()=>{connects++;}});
 mail.close();await assert.rejects(mail.session('INBOX',async()=>assert.fail('closed operation')), {code:'SESSION_CLOSED'});
 assert.equal(connects,0);
});

for(const late of ['connect','lock'])test(`timeout fences late ${late} completion and further dispatch`,async()=>{
 const originalTimer=globalThis.setTimeout;
 globalThis.setTimeout=(fn,ms,...args)=>originalTimer(fn,ms===30000?5:ms,...args);
 let operations=0,released=0;
 const delay=()=>new Promise(resolve=>originalTimer(resolve,20));
 const {mail,client,dispatches}=sessionFixture({
  connect:async()=>{if(late==='connect')await delay();},
  lock:async()=>{if(late==='lock')await delay();return {release(){released++;}};}
 });
 try{
  await assert.rejects(mail.session('INBOX',async()=>{operations++;}),{code:'TIMEOUT'});
  await new Promise(resolve=>originalTimer(resolve,35));
  assert.equal(operations,0);assert.equal(released,late==='lock'?1:0);
  assert.throws(()=>client.exec('FETCH',[]),{code:'SESSION_CLOSED'});assert.equal(dispatches(),0);
 }finally{globalThis.setTimeout=originalTimer;mail.close();}
});
