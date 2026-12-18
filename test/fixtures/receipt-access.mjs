import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { syntheticInbox } from './catchup-imap.mjs';

export function configureReceiptTests(startBoundary){
  test.before(async t=>{
    const dir=await mkdtemp(path.join(tmpdir(),'receipt-'));
    const original=process.env.MAIL_MCP_CONFIG;
    t.after(async()=>{
      process.env.MAIL_MCP_CONFIG=original;
      await rm(dir,{recursive:true,force:true});
    });
    const config=JSON.parse(await readFile(new URL('./runtime-config.json',import.meta.url),'utf8'));
    process.env.MAIL_MCP_CONFIG=path.join(dir,'config.json');
    await writeFile(process.env.MAIL_MCP_CONFIG,JSON.stringify({...config,startBoundary}),{mode:0o600});
  });
}

export function checkReceiptAccess(startBoundary,scenario,receiptDates,eligible){
  test('MCP and monitor use INTERNALDATE across '+scenario,async t=>{
    const {catchupRead}=await import('../../src/catchup-read.js');
    const {createFixedBackendServer}=await import('../../src/backend-server.js');
    const {workflow}=await import('../../src/mailbox-workflow.js');
    const mail=catchupRead({async read(run){
      const connection=syntheticInbox({receiptDates,body:'plain'});
      try{return await connection.read(run);}
      finally{connection.close();}
    }});
    const server=createFixedBackendServer(mail,{secret:''});
    const client=new Client({name:'receipt',version:'1'});
    const [a,b]=InMemoryTransport.createLinkedPair();
    t.after(async()=>{await client.close();await server.close();});
    await server.connect(b);
    await client.connect(a);
    const window={uidValidity:'777',afterUid:0,upperUid:2};
    const call=(name,args)=>client.callTool({name,arguments:{account:'primary',...args}});
    const error=result=>JSON.parse(result.content[0].text).error;
    const inspect=await call('mail_list',{inspect:true});
    assert.deepEqual(inspect.structuredContent.startBoundary,startBoundary);
    for(const result of [await call('mail_list',{cursor:window}),await call('mail_search',{window,filters:{subject:'Synthetic'}})]){
      if(eligible) assert.deepEqual(result.structuredContent.messages.map(m=>m.uid),eligible);
      else assert.equal(error(result),'RECEIVED_DATE_REQUIRED');
    }
    const fetch=uid=>call('mail_fetch',{window,uid,uidValidity:'777'});
    const first=await fetch(1);
    if(eligible?.includes(1)) assert.equal(first.structuredContent.uid,1);
    else assert.equal(error(first),eligible?'OUTSIDE_START_BOUNDARY':'RECEIVED_DATE_REQUIRED');
    assert.equal((await fetch(2)).structuredContent.uid,2);

    const file=path.join(path.dirname(process.env.MAIL_MCP_CONFIG),scenario+'.json');
    const run=action=>workflow(action,{mail,file});
    await run({action:'init',uidValidity:'777',afterUid:0});
    if(eligible) assert.equal((await run({action:'next'})).body.uid,eligible[0]);
    else{
      await assert.rejects(run({action:'next'}),{code:'RECEIVED_DATE_REQUIRED'});
      assert.equal((await run({action:'status'})).cursor.afterUid,0);
    }
  });
}
