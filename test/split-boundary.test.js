import test from 'node:test';import assert from 'node:assert/strict';
import { mkdtemp,mkdir,copyFile,readFile,writeFile,rm,symlink,readlink,readdir,lstat,realpath,rename } from 'node:fs/promises';import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';import os from 'node:os';import { createHash } from 'node:crypto';import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildBackend,buildWorkflow,fingerprints,WORKFLOW_FILES } from '../scripts/split-build.mjs';
import { EventEmitter } from 'node:events';
import { createFixedBackendServer } from '../src/backend-server.js';import { catchupRead } from '../src/catchup-read.js';import { openInboxConnection } from '../src/inbox-connection.js';
const account='primary',window={uidValidity:'777',afterUid:0,upperUid:1};
const secret='synthetic-canary-DO-NOT-RETURN';
const summary={uid:1,messageId:'<1@example.invalid>',subject:'synthetic',from:[],to:[],date:'2026-10-14T00:00:00.000Z',size:4,read:false,receivedAt:'2026-10-14T00:00:00.000Z'};
const page=()=>({mailbox:'INBOX',uidValidity:'777',messages:[{...summary}],window,nextCursor:{...window,afterUid:1},hasMore:false});
const body=()=>({mailbox:'INBOX',uidValidity:'777',...summary,text:'safe',bodyBytes:4,bodyMayBeTruncated:false,attachments:[],readStatePreserved:true,contentTrust:'Untrusted mail'});
async function connected(mail,run){const server=createFixedBackendServer(mail,{secret}),client=new Client({name:'mock',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);try{await run(client);}finally{await client.close();await server.close();}}
test('fixed backend rejects other accounts, host/command/secret injection, oversized windows and write tools before mail access',async()=>{
 let accesses=0;await connected(new Proxy({},{get:()=>()=>{accesses++;throw Error('unexpected');}}),async c=>{
 for(const request of [
 {name:'mail_list',arguments:{account:'other',inspect:true}},
 {name:'mail_list',arguments:{account,inspect:true,host:'attacker.invalid'}},
 {name:'mail_list',arguments:{account,inspect:true,command:'/bin/sh'}},
 {name:'mail_list',arguments:{account,inspect:true,password:'synthetic-input'}},
 {name:'mail_list',arguments:{account,baseline:true}},
 {name:'mail_fetch',arguments:{account,uid:1,uidValidity:'777',window:{...window,upperUid:201}}},
 {name:'mail_fetch',arguments:{account,uid:2,uidValidity:'777',window}},
 {name:'mail_list',arguments:{account,cursor:{uidValidity:'888',afterUid:0,upperUid:1}}},
 {name:'mail_delete',arguments:{account,uid:1}}
 ]){const r=await c.callTool(request);assert.equal(r.isError,true);assert.ok(!JSON.stringify(r).includes(secret));}
 });assert.equal(accesses,0);
});
test('fixed backend accepts the upper UID and rejects rows outside a 200-position window',async()=>{
 const span={uidValidity:'777',afterUid:100,upperUid:300};
 let uid=300;
 await connected({page:async()=>({
  mailbox:'INBOX',uidValidity:'777',messages:[{...summary,uid}],window:span,
  nextCursor:{...span,afterUid:300},hasMore:false
 })},async c=>{
  const call=()=>c.callTool({name:'mail_list',arguments:{account,cursor:span}});
  const accepted=await call();
  assert.equal(accepted.isError,undefined);
  assert.equal(accepted.structuredContent.messages[0].uid,300);
  for(uid of [100,301]){
   const result=await call();
   assert.equal(result.isError,true);
   assert.deepEqual(JSON.parse(result.content[0].text),{error:'REQUEST_OR_OUTPUT_REJECTED'});
  }
  uid=301;
  const search=subject=>c.callTool({name:'mail_search',arguments:{account,window:span,filters:{subject}}});
  const filtered=await search('no match');
  assert.equal(filtered.isError,undefined);
  assert.deepEqual(filtered.structuredContent.messages,[]);
  assert.equal((await search(summary.subject)).isError,true);
 });
});
test('fixed backend validates bounded output and never forwards unknown secret fields, credential strings or changed Seen state',async()=>{
 let response=page();await connected({page:async()=>response},async c=>{
 const call=()=>c.callTool({name:'mail_list',arguments:{account,cursor:{...window,upperUid:1}}});
 assert.equal((await call()).isError,undefined);
 for(const bad of [{...page(),password:secret},{...page(),messages:[{...summary,subject:secret}]},{...page(),messages:[{...summary,receivedAt:'2025-12-31T23:59:59.999Z'}]}, {...page(),messages:Array(201).fill(summary)}]){
 response=bad;const r=await call();assert.equal(r.isError,true);assert.ok(!JSON.stringify(r).includes(secret));
 }
 });
 const valid=body();delete valid.receivedAt;
 await connected({windowBody:async()=>({...valid,readStatePreserved:false})},async c=>{const r=await c.callTool({name:'mail_fetch',arguments:{account,uid:1,uidValidity:'777',window}});assert.equal(r.isError,true);});
});
test('backend checks actual receipt timestamp before requesting an out-of-boundary body',async()=>{
 const client=Object.assign(new EventEmitter(),{mailbox:{uidValidity:777n,uidNext:2,readOnly:true},connect:async()=>{},close:()=>{},getMailboxLock:async()=>({release:()=>{}}),
  fetchOne:async(_uid,q)=>q.bodyStructure?assert.fail('no body'):{uid:1,internalDate:new Date('2025-12-31T23:59:59.999Z')},download:()=>assert.fail('no body')});
 const connection=openInboxConnection({config:()=>({host:'imap.example.invalid',user:account,pass:'synthetic'}),clientFactory:()=>client});
 try{await assert.rejects(catchupRead(connection).windowBody({uid:1,uidValidity:'777',window}),{code:'OUTSIDE_START_BOUNDARY'});}finally{connection.close();}
});
test('fixed backend permits bounded metadata, structured search and inline PEEK results only',async()=>{
 const text=body();delete text.receivedAt;
 await connected({inspect:async()=>({mailbox:'INBOX',uidValidity:'777',uidNext:2,startBoundary:{date:'2026-01-01',timeZone:'Etc/UTC',utc:'2026-01-01T00:00:00.000Z'}}),page:async()=>page(),windowBody:async()=>text},async c=>{
 for(const request of [{name:'mail_list',arguments:{account,inspect:true}},{name:'mail_search',arguments:{account,window,filters:{subject:'synthetic'},limit:1}},{name:'mail_fetch',arguments:{account,uid:1,uidValidity:'777',window}}]){const result=await c.callTool(request);assert.equal(result.isError,undefined);assert.equal(result.structuredContent.account,account);assert.ok(!JSON.stringify(result).includes(secret));}
 });
});
test('workflow-only update changes workflow bytes but leaves frozen helper, signature and entire backend unchanged; backend cannot load workflow',async()=>{
 // Foundation and Node canonicalize macOS /var aliases differently. Keep the native
 // anti-symlink guards intact and use an owned workspace fixture with one canonical path.
 const project=process.cwd(),tmp=await mkdtemp(path.join(project,'.split-boundary-'));const backend=tmp+'/backend',source=tmp+'/workflow-source';
 try{
  const built=await buildBackend(project,backend);const before=await fingerprints(backend);
  const identity=()=>{const r=spawnSync('/usr/bin/codesign',['-d','--verbose=4',backend+'/MailMcpBridge'],{encoding:'utf8'});assert.equal(r.status,0);return r.stderr.split('\n').find(l=>l.startsWith('CDHash='));};const originalIdentity=identity();
  await buildWorkflow(project,tmp+'/workflow-a');
  const automation='/src/typed/notification-automation.ts';
  assert.equal(existsSync(backend+'/payload'+automation),false);
  const {notifications}=await import(tmp+'/workflow-a'+automation);
  assert.equal((await notifications({action:'enable',intervalMinutes:5,destination:'room'},{})).status,'AUTOMATION_UNAVAILABLE');
  assert.equal(existsSync(tmp+'/workflow-a/src/backend-mail.js'),false);assert.equal(existsSync(tmp+'/workflow-a/node_modules/imapflow'),false);
  for(const n of WORKFLOW_FILES){await mkdir(path.dirname(source+'/src/'+n),{recursive:true});await copyFile(project+'/src/'+n,source+'/src/'+n);}
  const marker=tmp+'/WORKFLOW_WAS_LOADED';
  await writeFile(source+'/src/typed/mailbox-workflow.ts',`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'loaded');throw Error('workflow must not run inside backend');\n`);
  await buildWorkflow(project,tmp+'/workflow-b',{sourceProject:source});
  const workflowA=JSON.parse(await readFile(tmp+'/workflow-a/build-identity.json','utf8'));
  const workflowB=JSON.parse(await readFile(tmp+'/workflow-b/build-identity.json','utf8'));
  const {['build-identity.json']:identityFile,...payloadFiles}=await fingerprints(tmp+'/workflow-a');
  assert.equal(workflowA.buildSha256,createHash('sha256').update(JSON.stringify(payloadFiles)).digest('hex'));
  assert.ok(identityFile&&workflowA.version);
  assert.equal(workflowB.sourceSha,null);
  assert.notEqual(workflowA.buildSha256,workflowB.buildSha256);
  assert.notEqual(createHash('sha256').update(await readFile(tmp+'/workflow-a/src/typed/mailbox-workflow.ts')).digest('hex'),createHash('sha256').update(await readFile(tmp+'/workflow-b/src/typed/mailbox-workflow.ts')).digest('hex'));
  assert.deepEqual(await fingerprints(backend),before);assert.equal(identity(),originalIdentity);
  assert.ok(!Object.keys(before).some(p=>/workflow|backend-client|backend-request/.test(p)&&p.startsWith('payload/src/')));
  assert.ok(existsSync(backend+'/payload/src/typed/backend-server.ts'));
  assert.ok(!existsSync(backend+'/payload/node_modules/typescript'));
  const client=new Client({name:'split-probe',version:'1'});
  const transport=new StdioClientTransport({command:backend+'/payload/node',args:[backend+'/payload/src/backend-index.js'],cwd:tmp+'/workflow-b',env:{PATH:'/usr/bin:/bin',MAIL_MCP_ACCOUNT:account,MAIL_MCP_PASSWORD:secret,MAIL_MCP_CONFIG:backend+'/payload/runtime-config.json'},stderr:'pipe'});
  let errors='';transport.stderr.on('data',c=>errors+=c);
  await client.connect(transport);const tools=await client.listTools();assert.deepEqual(tools.tools.map(t=>t.name).sort(),['mail_fetch','mail_list','mail_search']);
  const rejected=await client.callTool({name:'mail_list',arguments:{account,inspect:true,command:'../workflow-b/src/typed/mailbox-workflow.ts'}});assert.equal(rejected.isError,true);
  await client.close();assert.equal(existsSync(marker),false);assert.ok(!errors.includes(secret));
  const gate=spawnSync(backend+'/MailMcpBridge',[account],{encoding:'utf8'});assert.equal(gate.stderr,'INSTALLATION_NOT_APPROVED\n');
  assert.equal(built.helperSha256,before.MailMcpBridge);
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('split builds refuse existing output paths without changing them',async()=>{
 const project=process.cwd(),tmp=await mkdtemp(path.join(project,'.split-boundary-'));
 try{
  for(const build of [buildBackend,buildWorkflow]){
   const target=path.join(tmp,build.name);
   const empty=target+'-empty',link=target+'-link',missing=target+'-missing';
   await mkdir(target);
   await mkdir(empty);
   await symlink(missing,link);
   const manifest=path.join(target,'manifest.json');
   await writeFile(manifest,'preexisting manifest');
   await assert.rejects(build(project,target),{message:'NO_OVERWRITE'});
   await assert.rejects(build(project,empty),{message:'NO_OVERWRITE'});
   await assert.rejects(build(project,link),{message:'NO_OVERWRITE'});
   assert.equal(await readFile(manifest,'utf8'),'preexisting manifest');
   assert.deepEqual(await readdir(target),['manifest.json']);
   assert.deepEqual(await readdir(empty),[]);
   assert.equal(await readlink(link),missing);
  }
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('split builds leave one complete output when two calls target the same path',async t=>{
 const project=process.cwd(),tmp=await mkdtemp(path.join(project,'.split-boundary-'));
 try{
  for(const build of [buildBackend,buildWorkflow]){
   await t.test(build.name,async ()=>{
    const target=path.join(tmp,build.name);
    const [first,second]=await Promise.allSettled([build(project,target),build(project,target)]);
    const [winner,loser]=first.status==='fulfilled'?[first,second]:[second,first];
    assert.equal(winner.status,'fulfilled',winner.reason);
    assert.equal(loser.status,'rejected');
    assert.equal(loser.reason.message,'NO_OVERWRITE');
    if(build===buildBackend){
     const result=spawnSync(path.join(target,'MailMcpBridge'),['--verify-stage'],{encoding:'utf8'});
     assert.equal(result.status,0,result.stderr);
     assert.equal(result.stdout,'RELEASE_INTEGRITY_OK\n');
    }else{
     assert.deepEqual(await fingerprints(target),winner.value.files);
    }
   });
  }
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('split builds can retry the same output after a write-time failure',async t=>{
 const project=process.cwd(),tmp=await realpath(await mkdtemp(path.join(project,'.split-boundary-')));
 try{
  for(const build of [buildBackend,buildWorkflow]){
   await t.test(build.name,async t=>{
    const target=path.join(tmp,build.name);
    const [operation,source,alreadyWritten]=build===buildBackend
     ? ['readFile',path.join(project,'native/FixedBackendBridge.swift'),path.join(target,'manifest.json')]
     : ['copyFile',path.join(project,'src/backend-request.js'),path.join(target,'src/backend-client.js')];
    const original=fs[operation];
    t.mock.method(fs,operation,async (file,...args)=>{
     if(file!==source)return original(file,...args);
     assert.ok(await lstat(alreadyWritten));
     throw Error('synthetic late build failure');
    });
    syncBuiltinESMExports();
    try{
     await assert.rejects(build(project,target),{message:'synthetic late build failure'});
    }finally{
     t.mock.restoreAll();
     syncBuiltinESMExports();
    }
    await assert.rejects(lstat(target),{code:'ENOENT'});
    await build(project,target);
    assert.ok((await lstat(target)).isDirectory());
   });
  }
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('a failed split build preserves a replacement output directory',async t=>{
 const project=process.cwd(),tmp=await realpath(await mkdtemp(path.join(project,'.split-boundary-')));
 const target=path.join(tmp,'workflow'),displaced=path.join(tmp,'displaced');
 const copy=fs.copyFile;
 try{
  t.mock.method(fs,'copyFile',async (source,destination,...args)=>{
   if(destination!==path.join(target,'src/backend-request.js'))return copy(source,destination,...args);
   await rename(target,displaced);
   await mkdir(target);
   await writeFile(path.join(target,'keep'),'replacement');
   throw Error('synthetic displaced output');
  });
  syncBuiltinESMExports();
  await assert.rejects(buildWorkflow(project,target),error=>{
   assert.ok(error instanceof AggregateError);
   assert.deepEqual(error.errors.map(item=>item.message),['synthetic displaced output','BUILD_OUTPUT_CHANGED']);
   return true;
  });
  assert.equal(await readFile(path.join(target,'keep'),'utf8'),'replacement');
 }finally{
  t.mock.restoreAll();
  syncBuiltinESMExports();
  await rm(tmp,{recursive:true,force:true});
 }
});

test('failed package lookup leaves no target behind, so a rerun is not blocked',async()=>{
 const tmp=await mkdtemp(path.join(os.tmpdir(),'split-lookup-')),PATH=process.env.PATH;process.env.PATH='/usr/bin:/bin';
 try{await assert.rejects(buildWorkflow(process.cwd(),tmp+'/target'),{message:'LOCK_LIST_FAILED'});assert.equal(existsSync(tmp+'/target'),false);}
 finally{process.env.PATH=PATH;await rm(tmp,{recursive:true,force:true});}
});
test('undeclared workflow import leaves no output and allows a retry at the same path',async()=>{
 const project=process.cwd(),tmp=await mkdtemp(path.join(project,'.split-boundary-')),source=tmp+'/source';
 const target=tmp+'/workflow',entry='/src/backend-request.js';
 try{
 for(const n of WORKFLOW_FILES){await mkdir(path.dirname(source+'/src/'+n),{recursive:true});await copyFile(project+'/src/'+n,source+'/src/'+n);}
 await writeFile(source+'/src/not-in-declared-payload.js','export {};\n');
 await writeFile(source+entry,"await import('./not-in-declared-payload.js');\n");
 await assert.rejects(buildWorkflow(project,target,{sourceProject:source}),{message:'SOURCE_CLOSURE_REJECTED'});
 assert.equal(existsSync(target),false);
 await copyFile(project+entry,source+entry);
 await buildWorkflow(project,target,{sourceProject:source});
 assert.equal(existsSync(target+entry),true);
 }finally{await rm(tmp,{recursive:true,force:true});}
});
test('workflow preflight refuses a symlinked source directory before creating output',async()=>{
 const project=process.cwd(),tmp=await mkdtemp(path.join(project,'.split-boundary-'));
 const source=tmp+'/source',target=tmp+'/workflow';
 try{
  await mkdir(source+'/src',{recursive:true});
  for(const n of WORKFLOW_FILES.filter(n=>!n.includes('/')))await copyFile(project+'/src/'+n,source+'/src/'+n);
  await symlink(project+'/src/typed',source+'/src/typed','dir');
  await assert.rejects(buildWorkflow(project,target,{sourceProject:source}),{message:'BUILD_SYMLINK_REJECTED'});
  assert.equal(existsSync(target),false);
 }finally{await rm(tmp,{recursive:true,force:true});}
});
test('pnpm-lock.yaml stays a single YAML document so the GitHub dependency graph reads it',async()=>{
 const separators=(await readFile('pnpm-lock.yaml','utf8')).split('\n').filter(l=>/^---\s*$/.test(l)).length;
 assert.equal(separators,0,'pnpm-lock.yaml has a YAML document separator. pnpm 12 writes a second document when a project pins a pnpm version, and the GitHub dependency graph then stops reading the lockfile, so Dependabot alerts silently close. Keep the pnpm pin in mise.toml, which leaves the lockfile a single document.');
});
