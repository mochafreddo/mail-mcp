import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { openInboxConnection } from '../src/inbox-connection.js';
import { recentRead } from '../src/recent-read.js';
import { readTextBody, textPart, TEXT_BODY_BYTES } from '../src/catchup-read.js';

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
  const mail=recentRead(openInboxConnection({config:()=>({host:'imap.example.invalid',user:'primary',pass:'synthetic'}),clientFactory:()=>c}));
  return {mail,calls};
}
test('recent read limits the sequence window and fetches one inline text part; no attachments',async()=>{
  const {mail,calls}=fixture(); const recent=await mail.latest(3);assert.equal(recent.messages.length,3);
  const body=await mail.recentBody({uid:recent.messages[0].uid,uidValidity:recent.uidValidity});assert.equal(body.readStatePreserved,true);
  assert.deepEqual(calls.find(c=>c[0]==='fetchAll').slice(1),['98:100',{envelope:true,flags:true,size:true},{uid:false}]);
  assert.deepEqual(calls.find(c=>c[0]==='download').slice(1),[100,'1',{uid:true,maxBytes:TEXT_BODY_BYTES}]);
  assert.equal(calls.some(c=>c[0]==='search'),false);
  assert.equal(calls.filter(c=>c[0]==='fetchOne').length,2);
});
test('recent read distinguishes empty inbox, no text body, and changed read flag',async()=>{
  assert.deepEqual((await fixture({empty:true}).mail.latest(3)).messages,[]);
  await assert.rejects(fixture({noText:true}).mail.recentBody({uid:100,uidValidity:'777'}),{code:'NO_TEXT_BODY'});
  await assert.rejects(fixture({changed:true}).mail.recentBody({uid:100,uidValidity:'777'}),{code:'READ_STATE_CHANGED'});
});
test('recent search is restricted to recent UIDs and body requests reject older/stale IDs',async()=>{
  const {mail,calls}=fixture();
  const result=await mail.recentSearch({unread:true},3);
  assert.deepEqual(result.messages.map(m=>m.uid),[100]);
  assert.deepEqual(calls.find(c=>c[0]==='search').slice(1),[{uid:'100,99,98',seen:false},{uid:true}]);
  await assert.rejects(mail.recentBody({uid:1,uidValidity:'777'}),{code:'OUTSIDE_RECENT_WINDOW'});
  await assert.rejects(mail.recentBody({uid:100,uidValidity:'778'}),{code:'STALE_UID'});
  const body=await mail.recentBody({uid:100,uidValidity:'777'});assert.equal(body.text,'private body');assert.equal(body.readStatePreserved,true);
});
test('recent read rejects wide windows and other mailboxes before mail access',async()=>{
  const mail=recentRead(openInboxConnection({config:()=>({host:'imap.example.invalid',user:'primary',pass:'synthetic'}),clientFactory:()=>assert.fail('no access')}));
  await assert.rejects(mail.latest(6),{code:'LOCAL_INPUT_REJECTED'});
  await assert.rejects(mail.recentBody({mailbox:'Other',uid:1,uidValidity:'777'}),{code:'MAILBOX_NOT_ALLOWED'});
  await assert.rejects(mail.recentBody({uid:0,uidValidity:'777'}));
});
test('text part selector skips named/attached and forwarded content, prefers inline plain text',()=>{
  assert.equal(textPart({type:'multipart/mixed',childNodes:[{type:'text/plain',part:'1',parameters:{name:'file.txt'}},{type:'message/rfc822',part:'2',childNodes:[{type:'text/plain',part:'2.1'}]},{type:'text/html',part:'3'},{type:'text/plain',part:'4'}]}).selected.part,'4');
  assert.equal(textPart({type:'text/plain'}).selected.part,'1');
});
// Characterization: expected text is the output of the mailparser 3.9.38 path this conversion replaced.
test('HTML-only body converts to plain text without style, script or markup',async()=>{
  const html='<html><head><style>p{color:red}</style><script>x()</script></head><body>\r\n<p>Hello <b>world</b> &amp; caf&eacute; 한글</p>\r\n<ul><li>one</li><li>two</li></ul><a href="https://example.invalid/x">link</a><br><table><tr><td>a</td><td>b</td></tr></table></body></html>\r\n';
  const client={mailbox:{uidValidity:777n},
    fetchOne:async uid=>({uid,size:1,flags:new Set(),envelope:{subject:'s'},bodyStructure:{type:'text/html',part:'1'}}),
    download:async()=>({meta:{contentType:'text/html'},content:Readable.from([Buffer.from(html)])})};
  assert.equal((await readTextBody(client,5,'777')).text,'Hello world & café 한글\n\n * one\n * two\n\nlink [https://example.invalid/x]\n\n\nab');
});
