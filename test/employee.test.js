import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {serveEmployee} from '../src/employee-session.js';
import {syntheticInbox} from './fixtures/catchup-imap.mjs';

const receipt={username:'test@example.invalid',uidValidity:'777',startBoundary:{date:null,timeZone:'UTC',utc:null}};

test('employee MCP checks metadata before an explicit list and read',async t=>{
  const message='금요일 회의가 오후 2시에서 3시로 변경됐습니다. 참석 가능 여부를 목요일까지 알려 주세요.';
  let inbox=syntheticInbox({body:'plain',text:message});
  const operations=[];
  const connection={read:run=>inbox.read((client,evidence)=>run(new Proxy(client,{
    get(target,key){
      if(['fetchAll','fetchOne','download'].includes(key)) operations.push(key);
      return target[key];
    }
  }),evidence)),diagnostics:()=>inbox.diagnostics(),close:()=>inbox.close()};
  const options={connect:()=>connection,savedPassword:async()=>null,askPassword:async()=>'synthetic-only'};
  const [a,b]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'synthetic',version:'1'});
  process.env.MAIL_MCP_CONFIG='forbidden';
  await assert.rejects(serveEmployee(receipt,b,options),/CONFIG_REJECTED/);
  delete process.env.MAIL_MCP_CONFIG;
  const server=await serveEmployee(receipt,b,options);
  t.after(async()=>{await client.close();await server.close();});
  await client.connect(a);
  assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name).sort(),['mail_fetch','mail_list','mail_search','mail_status']);
  const call=(name,args)=>client.callTool({name,arguments:args});
  const status=await call('mail_status',{});
  assert.equal(status.structuredContent.ready,true);
  assert.equal(JSON.stringify(status).includes(receipt.username),false);
  assert.deepEqual(operations,[]);
  const window={uidValidity:'777',afterUid:0,upperUid:2};
  const list=await call('mail_list',{account:'primary',cursor:window});
  assert.deepEqual(list.structuredContent.messages.map(m=>m.uid),[1,2]);
  const read=await call('mail_fetch',{account:'primary',uid:1,uidValidity:'777',window});
  assert.equal(read.structuredContent.text,message);
  assert.equal(read.structuredContent.readStatePreserved,true);
  const after=await call('mail_list',{account:'primary',cursor:window});
  assert.equal(list.structuredContent.messages[0].read,false);
  assert.deepEqual(after.structuredContent.messages,list.structuredContent.messages);
  assert.ok(operations.includes('download'));
  await inbox.close();
  inbox=syntheticInbox({body:'plain',text:message,changedReadState:true});
  const changed=await call('mail_fetch',{account:'primary',uid:1,uidValidity:'777',window});
  assert.equal(changed.isError,true);
  assert.equal(JSON.parse(changed.content[0].text).error,'READ_STATE_CHANGED');
  assert.equal(JSON.stringify(changed).includes(message),false);
});
