import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {serveEmployee} from '../src/employee-session.js';
import {syntheticInbox} from './fixtures/catchup-imap.mjs';

const receipt={username:'test@example.invalid',uidValidity:'777',startBoundary:{date:null,timeZone:'UTC',utc:null}};
const window={uidValidity:'777',afterUid:0,upperUid:2};
const nested=levels=>'<p>Readable start</p>'+'<div>'.repeat(levels)+'innermost'+'</div>'.repeat(levels);

test('employee MCP reads and searches past a deeply nested HTML message',async t=>{
  let inbox;
  const [a,b]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'synthetic',version:'1'});
  delete process.env.MAIL_MCP_CONFIG;
  const server=await serveEmployee(receipt,b,{
    connect:()=>({read:run=>inbox.read(run),diagnostics:()=>inbox.diagnostics(),close:()=>inbox.close()}),
    savedPassword:async()=>null,askPassword:async()=>'synthetic-only'
  });
  t.after(async()=>{await client.close();await server.close();});
  await client.connect(a);
  const call=async(html,name,args)=>{
    inbox=syntheticInbox({html});
    const result=await client.callTool({name,arguments:{account:'primary',window,...args}});
    assert.ok(!result.isError,result.content[0].text);
    return result.structuredContent;
  };
  const fetchFirst=html=>call(html,'mail_fetch',{uid:1,uidValidity:'777'});

  await t.test('returns the readable part and marks it incomplete',async()=>{
    const read=await fetchFirst(nested(5500));
    assert.match(read.text,/^Readable start\s+\.\.\.$/);
    assert.equal(read.bodyMayBeTruncated,true);
  });
  await t.test('finds a later message and reports incomplete coverage',async()=>{
    const found=await call(nested(5500),'mail_search',{filters:{body:'synthetic body'}});
    assert.deepEqual(found.messages.map(m=>m.uid),[2]);
    assert.equal(found.coverage,'incomplete');
  });
  await t.test('marks a second body element below the depth limit as missing',async()=>{
    const read=await fetchFirst('<body>First</body>'+'<div>'.repeat(5500)+'<body>Second</body>');
    assert.equal(read.text,'First');
    assert.equal(read.bodyMayBeTruncated,true);
  });
  // html-to-text 10.0.1 throws on a Roman list number above 9999.
  await t.test('goes on past HTML that the converter rejects',async()=>{
    const html='<ol type="I" start="10000"><li>Item</li></ol>';
    const read=await fetchFirst(html);
    assert.equal(read.text,'');
    assert.equal(read.bodyMayBeTruncated,true);
    const found=await call(html,'mail_search',{filters:{body:'synthetic body'}});
    assert.deepEqual(found.messages.map(m=>m.uid),[2]);
    assert.equal(found.coverage,'incomplete');
  });
  await t.test('keeps ordinary nesting whole, including an ellipsis the sender wrote',async()=>{
    const html=nested(300)+'<p>...</p>';
    const read=await fetchFirst(html);
    assert.match(read.text,/^Readable start\s+innermost\s+\.\.\.$/);
    assert.equal(read.bodyMayBeTruncated,false);
    const found=await call(html,'mail_search',{filters:{body:'innermost'}});
    assert.deepEqual(found.messages.map(m=>m.uid),[1]);
    assert.equal(found.coverage,'window-complete');
  });
});
