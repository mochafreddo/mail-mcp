import test from 'node:test';import assert from 'node:assert/strict';
import fs,{mkdtemp,readFile,writeFile,rm,stat,readdir,symlink} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {existsSync} from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {inspectState,transferState,recoverTransferLocks} from '../src/typed/state-transfer.ts';
import {validateRuntimeConfig} from '../src/typed/runtime-config.ts';
const sha=b=>createHash('sha256').update(b).digest('hex');
const fixture=JSON.parse(await readFile(new URL('./fixtures/runtime-config.json',import.meta.url)));
function state(config,phase='uncertain'){
 const deliveryId=sha(JSON.stringify([config.accountId,'777',32]));
 return {version:2,account:config.accountId,mailbox:'INBOX',startBoundary:config.startBoundary,cursor:{uidValidity:'777',afterUid:31,upperUid:35},pending:{uid:32,window:{uidValidity:'777',afterUid:31,upperUid:35},deliveryId,dedupKey:'a'.repeat(64),phase},delivered:['b'.repeat(64)],accepted:[{deliveryId:'c'.repeat(64),acceptanceRefHash:'d'.repeat(64)}]};
}
async function setup(run){const dir=await mkdtemp(path.join(process.cwd(),'.state-transfer-'));const source=dir+'/old.json',target=dir+'/next.json';
 const config=validateRuntimeConfig({...fixture,accountId:'user@example.invalid',statePath:target,statePolicy:'resume-only',startBoundary:{date:'2026-01-01',timeZone:'Asia/Seoul',utc:'2025-12-31T15:00:00.000Z'}});
 const original=state(config);const bytes=Buffer.from(JSON.stringify(original));await writeFile(source,bytes,{mode:0o600});const request={mode:'migrate',source,target,sourceSha256:sha(bytes)};
 try{await run({dir,source,target,config,original,bytes,request});}finally{await rm(dir,{recursive:true,force:true});}}
test('migration copies complete ID-only v2 bytes once, preserving checkpoint, pending and acceptance; source unchanged',()=>setup(async f=>{
 const before=await stat(f.source);assert.equal((await transferState(f.request,f.config)).status,'COPIED');assert.deepEqual(await readFile(f.target),f.bytes);assert.deepEqual(await readFile(f.source),f.bytes);assert.equal((await stat(f.source)).mtimeMs,before.mtimeMs);assert.equal((await stat(f.target)).mode&0o777,0o600);
 assert.equal((await transferState(f.request,f.config)).status,'ALREADY_COPIED');
 const configFile=f.dir+'/runtime.json';await writeFile(configFile,JSON.stringify(f.config),{mode:0o600});
 for(const action of ['status','next']){const r=spawnSync(process.execPath,['src/backend-request.js'],{input:JSON.stringify({action}),encoding:'utf8',env:{PATH:'/usr/bin:/bin',MAIL_MCP_CONFIG:configFile}});assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).status,'DELIVERY_RECONCILIATION_REQUIRED');}
 assert.deepEqual(await readFile(f.target),f.bytes);
}));
test('ready pending also preserves exact deliveryId and all fields',()=>setup(async f=>{const b=Buffer.from(JSON.stringify(state(f.config,'ready')));await writeFile(f.source,b);await transferState({...f.request,sourceSha256:sha(b)},f.config);assert.deepEqual(await readFile(f.target),b);}));
test('wrong hash/account/UIDVALIDITY/boundary/content/uninitialized source never publishes a target',()=>setup(async f=>{
 await assert.rejects(transferState({...f.request,sourceSha256:'0'.repeat(64)},f.config),{message:'SOURCE_CHANGED'});
 for(const bad of [{...f.original,account:'other'},{...f.original,cursor:{...f.original.cursor,uidValidity:'888'}},{...f.original,startBoundary:fixture.startBoundary},{...f.original,body:'synthetic'},{...f.original,cursor:null,pending:null}]){
 const b=Buffer.from(JSON.stringify(bad));await writeFile(f.source,b);await assert.rejects(transferState({...f.request,sourceSha256:sha(b)},f.config));assert.equal(existsSync(f.target),false);
 }
}));
test('malformed v2 delivery bookkeeping is rejected before publishing a target',t=>setup(async f=>{
 const oversizedUpperUid=f.original.pending.window.afterUid+201;
 const cases=[
  ['duplicate delivered entry',{...f.original,delivered:[...f.original.delivered,f.original.delivered[0]]}],
  ['duplicate accepted delivery ID',{...f.original,accepted:[...f.original.accepted,{...f.original.accepted[0],acceptanceRefHash:'e'.repeat(64)}]}],
  ['wrong pending delivery ID',{...f.original,pending:{...f.original.pending,deliveryId:'f'.repeat(64)}}],
  ['pending window wider than 200 UID positions',{
   ...f.original,cursor:{...f.original.cursor,upperUid:oversizedUpperUid},
   pending:{...f.original.pending,window:{...f.original.pending.window,upperUid:oversizedUpperUid}}
  }]
 ];
 for(const [name,state] of cases)await t.test(name,async()=>{
  const bytes=Buffer.from(JSON.stringify(state));await writeFile(f.source,bytes);
  await assert.rejects(transferState({...f.request,sourceSha256:sha(bytes)},f.config),{message:'STATE_REJECTED'});
  assert.equal(existsSync(f.target),false);
 });
}));
test('different target, existing advanced target, symlink and active lock all reject without overwrite',()=>setup(async f=>{
 await assert.rejects(transferState({...f.request,target:f.dir+'/wrong.json'},f.config),{message:'TRANSFER_TARGET_REJECTED'});
 await assert.rejects(transferState(f.request,{...f.config,statePolicy:'initialize-empty'}),{message:'CONFIG_REJECTED'});
 await writeFile(f.target,'synthetic-existing');await assert.rejects(transferState(f.request,f.config),{message:'TARGET_EXISTS'});assert.equal(await readFile(f.target,'utf8'),'synthetic-existing');await rm(f.target);
 await symlink(f.source,f.target);await assert.rejects(transferState(f.request,f.config));assert.deepEqual(await readFile(f.source),f.bytes);await rm(f.target);
 await writeFile(f.source+'.lock','runtime-owned');await assert.rejects(transferState(f.request,f.config),{message:'STATE_LOCKED'});assert.equal(await readFile(f.source+'.lock','utf8'),'runtime-owned');
}));
test('failed transfer lock write releases both acquired locks and permits retry',t=>setup(async f=>{
 const open=fs.open;
 const secondLock=[f.source,f.target].sort()[1]+'.lock';
 t.mock.method(fs,'open',async (file,...options)=>{
  const handle=await open(file,...options);
  if(file===secondLock&&options[0]==='wx'){
   t.mock.method(handle,'writeFile',async()=>{throw Error('LOCK_WRITE_FAILED');});
  }
  return handle;
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(transferState(f.request,f.config),{message:'STATE_LOCKED'});
 }finally{
  t.mock.restoreAll();
  syncBuiltinESMExports();
 }
 assert.deepEqual(await readFile(f.source),f.bytes);
 assert.deepEqual(await readdir(f.dir),[path.basename(f.source)]);
 assert.equal((await transferState(f.request,f.config)).status,'COPIED');
 assert.deepEqual(await readFile(f.target),f.bytes);
}));
test('transfer temporary file collision preserves the existing file and permits retry',t=>setup(async f=>{
 const open=fs.open;
 const existing=Buffer.from('synthetic existing temporary file');
 let collision;
 t.mock.method(fs,'open',async (file,...options)=>{
  if(file.startsWith(f.target+'.')&&file.endsWith('.tmp')&&options[0]==='wx'){
   collision=file;
   await writeFile(collision,existing,{flag:'wx'});
  }
  return open(file,...options);
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(transferState(f.request,f.config),{code:'EEXIST'});
 }finally{
  t.mock.restoreAll();
  syncBuiltinESMExports();
 }
 assert.deepEqual(await readFile(collision),existing);
 assert.deepEqual(await readFile(f.source),f.bytes);
 assert.deepEqual((await readdir(f.dir)).sort(),[path.basename(collision),path.basename(f.source)].sort());
 assert.equal((await transferState(f.request,f.config)).status,'COPIED');
 assert.deepEqual(await readFile(f.target),f.bytes);
 assert.deepEqual(await readFile(collision),existing);
}));
test('interruption before and after atomic publication supports safe restart without reset',()=>setup(async f=>{
 await assert.rejects(transferState(f.request,f.config,{beforePublish:async()=>{throw Error('synthetic interruption');}}));assert.equal(existsSync(f.target),false);assert.deepEqual(await readFile(f.source),f.bytes);
 await assert.rejects(transferState(f.request,f.config,{afterPublish:async()=>{throw Error('synthetic interruption');}}));assert.deepEqual(await readFile(f.target),f.bytes);assert.equal((await transferState(f.request,f.config)).status,'ALREADY_COPIED');
 assert.ok(!(await readdir(f.dir)).some(n=>n.endsWith('.lock')||n.endsWith('.tmp')));
}));
test('hard process exit leaves owned locks; retry blocks until explicit hash-verified dead-owner recovery',()=>setup(async f=>{
 const mod=new URL('../src/typed/state-transfer.ts',import.meta.url).href;
 const code=`import {transferState} from ${JSON.stringify(mod)};await transferState(${JSON.stringify(f.request)},${JSON.stringify(f.config)},{afterPublish:async()=>process.exit(86)});`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});assert.equal(child.status,86,child.stderr);
 await assert.rejects(transferState(f.request,f.config),{message:'STATE_LOCKED'});
 const locks=await Promise.all([f.source,f.target].map(async p=>({path:p+'.lock',sha256:sha(await readFile(p+'.lock'))})));
 const recovery={source:f.source,target:f.target,sourceSha256:f.request.sourceSha256,locks};
 await assert.rejects(recoverTransferLocks({...recovery,locks:[{...locks[0],sha256:'0'.repeat(64)}]},f.config),{message:'LOCK_CHANGED'});
 assert.equal((await recoverTransferLocks(recovery,f.config)).count,2);assert.equal((await transferState(f.request,f.config)).status,'ALREADY_COPIED');assert.deepEqual(await readFile(f.source),f.bytes);
}));
test('recovery never removes a live transfer or foreign runtime lock',()=>setup(async f=>{
 await transferState(f.request,f.config,{beforePublish:async()=>{
 const locks=await Promise.all([f.source,f.target].map(async p=>({path:p+'.lock',sha256:sha(await readFile(p+'.lock'))})));
 await assert.rejects(recoverTransferLocks({source:f.source,target:f.target,sourceSha256:f.request.sourceSha256,locks},f.config),{message:'LOCK_OWNER_ACTIVE'});
 }});
 await writeFile(f.source+'.lock','foreign-runtime-lock');await assert.rejects(recoverTransferLocks({source:f.source,target:f.target,sourceSha256:f.request.sourceSha256,locks:[{path:f.source+'.lock',sha256:sha('foreign-runtime-lock')}]},f.config));assert.equal(await readFile(f.source+'.lock','utf8'),'foreign-runtime-lock');
}));
test('rollback prepares a new legacy-compatible candidate with latest accepted IDs, never restores old snapshot over progress',()=>setup(async f=>{
 await transferState(f.request,f.config);const current={...f.original,cursor:{...f.original.cursor,afterUid:32},pending:null,delivered:[...f.original.delivered,'a'.repeat(64)],accepted:[...f.original.accepted,{deliveryId:f.original.pending.deliveryId,acceptanceRefHash:'e'.repeat(64)}]};const b=Buffer.from(JSON.stringify(current));await writeFile(f.target,b);
 const rollback={mode:'rollback',source:f.target,target:f.dir+'/rollback-proposal.json',sourceSha256:sha(b),baseline:f.source,baselineSha256:f.request.sourceSha256};await transferState(rollback,f.config);assert.deepEqual(await readFile(rollback.target),b);assert.deepEqual(await readFile(f.source),f.bytes);
 await assert.rejects(transferState({...rollback,target:f.source},f.config),{message:'TRANSFER_TARGET_REJECTED'});
 await assert.rejects(transferState({...rollback,baseline:f.target},f.config),{message:'TRANSFER_TARGET_REJECTED'});
 for(const bad of [{...current,accepted:f.original.accepted},{...current,delivered:[]},{...current,cursor:{...current.cursor,afterUid:30}},{...f.original,pending:{...f.original.pending,phase:'ready'}}]){const badBytes=Buffer.from(JSON.stringify(bad));await writeFile(f.target,badBytes);await assert.rejects(transferState({...rollback,target:f.dir+'/rejected.json',sourceSha256:sha(badBytes)},f.config),{message:'ROLLBACK_HISTORY_REJECTED'});assert.equal(existsSync(f.dir+'/rejected.json'),false);}
}));
