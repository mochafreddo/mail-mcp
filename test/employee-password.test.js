import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {serveEmployee} from '../src/employee-session.js';
import {loopbackImap} from './fixtures/loopback-imap.mjs';

const receipt={username:'test@example.invalid',uidValidity:'777',startBoundary:{date:null,timeZone:'UTC',utc:null},
  savePassword:true,registrations:{}};

test('the server asks for the password once and only when it needs it',async t=>{
  const mailbox={password:'synthetic-only',messages:[{uid:1}]};
  const imap=await loopbackImap(t,mailbox);
  delete process.env.MAIL_MCP_CONFIG;
  const dialogs=[];
  let savedReads=0;
  const askPassword=()=>{
    const dialog=Promise.withResolvers();
    dialogs.push(dialog);
    return dialog.promise;
  };
  const savedPassword=async()=>{savedReads++;return 'rejected-saved';};
  const [near,far]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'synthetic',version:'1'});
  const server=await serveEmployee(receipt,far,{askPassword,savedPassword,connect:imap.connect,wait:200});
  t.after(async()=>{await client.close();await server.close();});
  await client.connect(near);
  const status=async()=>{
    const result=await client.callTool({name:'mail_status',arguments:{}});
    return result.isError?JSON.parse(result.content[0].text).error:result.structuredContent;
  };
  const list=()=>client.callTool({name:'mail_list',arguments:{account:'primary',cursor:{uidValidity:'777',afterUid:0,upperUid:9}}});
  const answer=async(value,calls=[status()])=>{
    for(let tries=0;!dialogs.length&&tries<200;tries++) await sleep(5);
    assert.equal(dialogs.length,1,'one dialog opens');
    const dialog=dialogs.shift();
    if(value instanceof Error) dialog.reject(value);
    else dialog.resolve(value);
    return Promise.all(calls);
  };

  await client.listTools();
  assert.deepEqual([savedReads,dialogs.length],[0,0]);

  await t.test('a rejected saved password is not used again',async()=>{
    assert.equal(await status(),'AUTH_FAILED');
    assert.deepEqual(await answer('wrong'),['AUTH_FAILED']);
    assert.equal(savedReads,1);
    assert.equal(imap.logins,2);
  });

  await t.test('cancelling returns a fixed error and the next call asks again',async()=>{
    assert.deepEqual(await answer(Object.assign(Error(),{code:'USER_CANCELLED'})),['USER_CANCELLED']);
  });

  await t.test('calls share one dialog and a late entry works for the next call',async()=>{
    assert.deepEqual(await Promise.all([status(),status()]),['PASSWORD_PENDING','PASSWORD_PENDING']);
    assert.equal(await status(),'PASSWORD_PENDING');
    assert.equal(dialogs.length,1);
    dialogs.shift().resolve('synthetic-only');
    assert.deepEqual(await status(),{ready:true});
    assert.deepEqual(await status(),{ready:true});
    assert.equal(dialogs.length,0);
    assert.equal(imap.logins,3);
  });

  await t.test('mail that contains the password is withheld',async()=>{
    mailbox.messages=[{uid:1,subject:'synthetic-only'}];
    const result=await list();
    assert.equal(result.isError,true);
    assert.equal(JSON.stringify(result).includes('synthetic-only'),false);
  });

  await t.test('a password that stops working is forgotten',async()=>{
    await imap.drop();
    mailbox.password='changed-on-server';
    assert.equal(JSON.parse((await list()).content[0].text).error,'AUTH_FAILED');
    assert.deepEqual(await answer('changed-on-server'),[{ready:true}]);
  });

  for(const password of ['  two  spaces ','"double" and \'single\'','back\\slash \\n','비밀번호 é 🙂']) {
    await t.test('the mail server receives '+password,async()=>{
      await imap.drop();
      mailbox.password=password;
      assert.equal(JSON.parse((await list()).content[0].text).error,'AUTH_FAILED');
      assert.deepEqual(await answer(password),[{ready:true}]);
    });
  }

  await t.test('an unusable mailbox position is not ready',async()=>{
    await imap.drop();
    mailbox.uidNext=0;
    await list();
    assert.equal(await status(),'IMAP_UNAVAILABLE');
  });

  await t.test('closing the server ends a waiting entry without a new connection',async()=>{
    mailbox.password='changed-again';
    await imap.drop();
    await list();
    const logins=imap.logins;
    const waiting=status().catch(()=>'closed');
    while(!dialogs.length) await sleep(5);
    await client.close();
    dialogs.shift().resolve('changed-again');
    await waiting;
    await sleep(50);
    assert.equal(imap.logins,logins);
  });
});
