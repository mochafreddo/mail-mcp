import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {serveEmployee} from '../src/employee-session.js';
import {loopbackImap} from './fixtures/loopback-imap.mjs';

const username='test@example.invalid';
const profile={username,uidValidity:'777',startBoundary:{date:null,timeZone:'UTC',utc:null}};
const window={uidValidity:'777',afterUid:0,upperUid:9};

test('employee MCP keeps reading after a failure',async t=>{
  const mailbox={password:'synthetic-only',messages:[{uid:1},{uid:2}]};
  const imap=await loopbackImap(t,mailbox);
  delete process.env.MAIL_MCP_CONFIG;
  const [near,far]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'synthetic',version:'1'});
  const server=await serveEmployee({username,password:mailbox.password,profile},far,imap.connect);
  t.after(async()=>{await client.close();await server.close();});
  await client.connect(near);
  const call=async(name,input)=>{
    const result=await client.callTool({name,arguments:input});
    return result.isError?JSON.parse(result.content[0].text):result.structuredContent;
  };
  const list=()=>call('mail_list',{account:'primary',cursor:window});
  const fetch=uid=>call('mail_fetch',{account:'primary',uid,uidValidity:'777',window});
  const search=filters=>call('mail_search',{account:'primary',window,filters});
  const listed=async()=>(await list()).messages?.map(message=>message.uid);

  await t.test('one sign-in serves consecutive reads',async()=>{
    assert.deepEqual(await listed(),[1,2]);
    assert.equal((await fetch(1)).text,'Synthetic body');
    assert.equal(imap.logins,1);
  });

  await t.test('the next read signs in again after a pause outlasts the socket timeout',async()=>{
    await sleep(500);
    assert.deepEqual(await listed(),[1,2]);
    assert.equal(imap.logins,2);
  });

  await t.test('the next read signs in again after the server drops the connection',async()=>{
    await imap.drop();
    assert.deepEqual(await listed(),[1,2]);
    assert.equal(imap.logins,3);
  });

  await t.test('a vanished message does not interrupt other reads',async()=>{
    const before=imap.logins;
    const results=await Promise.all([fetch(5),fetch(1),fetch(2)]);
    assert.deepEqual(results.map(result=>result.error??result.uid),['NOT_FOUND',1,2]);
    assert.equal(imap.logins,before+1);
    assert.deepEqual(await listed(),[1,2]);
  });

  await t.test('a read works after the server stops answering',async()=>{
    mailbox.silentOn=/^UID FETCH/;
    const before=imap.logins;
    assert.equal((await list()).error,'IMAP_UNAVAILABLE');
    assert.equal(imap.logins,before+1);
    mailbox.silentOn=undefined;
    assert.deepEqual(await listed(),[1,2]);
  });

  await t.test('a read works after a message is rejected',async()=>{
    mailbox.messages=[{uid:1},{uid:2,markSeen:true}];
    assert.equal((await fetch(2)).error,'READ_STATE_CHANGED');
    assert.equal((await fetch(1)).uid,1);
  });

  await t.test('overlong headers are shortened and marked in list, search and fetch',async()=>{
    const recipients=Array.from({length:21},(_,i)=>['Recipient',`to${i}`]);
    mailbox.messages=[
      {uid:1,subject:'S'.repeat(1024),to:recipients.slice(1)},
      {uid:3,to:recipients},
      {uid:4,subject:'S'.repeat(1025),from:[['N'.repeat(257),'a'.repeat(400)]],messageId:`<${'m'.repeat(600)}@example.invalid>`,filename:'f'.repeat(513),subtype:'x'.repeat(200),attachments:51}
    ];
    const {messages}=await list();
    assert.deepEqual(messages.map(message=>message.uid),[1,3,4]);
    const [atLimit,crowded,long]=messages;
    assert.equal('shortened' in atLimit,false);
    assert.equal(crowded.to.length,20);
    assert.equal(crowded.to[19].address,'to19@example.invalid');
    assert.deepEqual(crowded.shortened,['to']);
    assert.equal(long.subject,'S'.repeat(1024));
    assert.deepEqual([long.from[0].name.length,long.from[0].address.length,long.messageId.length],[256,320,512]);
    assert.deepEqual(long.shortened,['messageId','subject','from']);

    assert.deepEqual((await search({unread:true})).messages,messages);
    const {receivedAt,...headers}=crowded;
    assert.partialDeepStrictEqual(await fetch(3),{...headers,text:'Synthetic body'});
    const body=await fetch(4);
    assert.equal(body.attachments.length,50);
    assert.deepEqual([body.attachments[0].filename.length,body.attachments[0].contentType.length],[512,128]);
    assert.deepEqual(body.shortened,['messageId','subject','from','attachments']);
  });

  await t.test('search reports a filter that could match a removed part as incomplete',async()=>{
    mailbox.messages=[{uid:1},{uid:4,subject:'S'.repeat(1024)+' budget'}];
    const missed=await search({subject:'budget'});
    assert.deepEqual([missed.messages,missed.coverage],[[],'incomplete']);
    const found=await search({subject:'report'});
    assert.deepEqual([found.messages.map(message=>message.uid),found.coverage],[[1],'incomplete']);
    assert.equal((await search({subject:'sss'})).coverage,'window-complete');
    assert.equal((await search({from:'nobody'})).coverage,'window-complete');
    mailbox.messages=[{uid:4,from:Array.from({length:21},(_,i)=>['Sender',`from${i}`])}];
    assert.equal((await search({from:'from20'})).coverage,'incomplete');
    assert.equal((await search({from:'from20',subject:'absent'})).coverage,'window-complete');
  });

  await t.test('a rejected password is not tried again',async()=>{
    await imap.drop();
    mailbox.password='changed-on-server';
    const before=imap.logins;
    assert.equal((await list()).error,'AUTH_FAILED');
    mailbox.password='synthetic-only';
    assert.equal((await list()).error,'AUTH_FAILED');
    assert.equal((await fetch(1)).error,'AUTH_FAILED');
    assert.equal(imap.logins,before+1);
  });
});
