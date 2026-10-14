// Offline administrator utility. Never imported by the MCP backend; no network or Keychain.
import {constants} from 'node:fs';
import {open,lstat,mkdir,link,unlink} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {createStateSchema} from './state-contract.ts';
import type {MailboxState} from './state-contract.ts';
import {validateRuntimeConfig} from './runtime-config.ts';
import type {RuntimeConfig} from './runtime-config.ts';
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const absolute=z.string().max(4096).refine(p=>path.isAbsolute(p)&&path.normalize(p)===p&&!/[\x00-\x1f\x7f]/.test(p));
const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
export const transferRequestSchema=z.object({mode:z.enum(['migrate','rollback']),source:absolute,target:absolute,sourceSha256:hash,baseline:absolute.optional(),baselineSha256:hash.optional()}).strict();
export type TransferRequest=z.infer<typeof transferRequestSchema>;
async function safeParent(file:string){
 const parent=path.dirname(file);await mkdir(parent,{recursive:true,mode:0o700});
 // Reject symlinks in every existing ancestor rather than just the last directory.
 let dir=parent;while(true){if((await lstat(dir)).isSymbolicLink())throw Error('STATE_PATH_REJECTED');const next=path.dirname(dir);if(next===dir)break;dir=next;}
}
export async function readStateBytes(file:string){
 const f=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const s=await f.stat();if(!s.isFile()||s.size>1048576)throw Error('STATE_REJECTED');return await f.readFile();}finally{await f.close();}
}
export function inspectState(bytes:Buffer,config:RuntimeConfig,expectedSha256:string){
 if(sha(bytes)!==expectedSha256)throw Error('SOURCE_CHANGED');
 let state:MailboxState;try{state=createStateSchema(config).parse(JSON.parse(bytes.toString('utf8')));}catch{throw Error('STATE_REJECTED');}
 if(!state.cursor)throw Error('EXPLICIT_START_REQUIRED');
 if(new Set(state.accepted.map(r=>r.deliveryId)).size!==state.accepted.length||new Set(state.delivered).size!==state.delivered.length)throw Error('STATE_REJECTED');
 if(state.pending&&state.pending.deliveryId!==sha(JSON.stringify([state.account,state.cursor.uidValidity,state.pending.uid])))throw Error('STATE_REJECTED');
 return state;
}
function verifyLineage(baseline:MailboxState,current:MailboxState){
 if(!baseline.cursor||!current.cursor||current.cursor.afterUid<baseline.cursor.afterUid||current.cursor.upperUid<baseline.cursor.upperUid)throw Error('ROLLBACK_HISTORY_REJECTED');
 if(!baseline.delivered.every(k=>current.delivered.includes(k))||!baseline.accepted.every(a=>current.accepted.some(b=>a.deliveryId===b.deliveryId&&a.acceptanceRefHash===b.acceptanceRefHash)))throw Error('ROLLBACK_HISTORY_REJECTED');
 const p=baseline.pending;
 if(p?.phase==='uncertain'&&!current.accepted.some(a=>a.deliveryId===p.deliveryId)&&!(current.pending?.deliveryId===p.deliveryId&&current.pending.phase==='uncertain'))throw Error('ROLLBACK_HISTORY_REJECTED');
 if(p?.phase==='ready'&&current.cursor.afterUid<p.uid&&current.pending?.deliveryId!==p.deliveryId)throw Error('ROLLBACK_HISTORY_REJECTED');
}
const lockSchema=z.object({kind:z.literal('mail-mcp-state-transfer-v1'),pid:z.number().int().positive(),id:z.string().uuid(),source:absolute,target:absolute,sourceSha256:hash,baseline:absolute.optional()}).strict();
async function acquire(file:string,record:unknown){const f=await open(file,'wx',0o600);try{await f.writeFile(JSON.stringify(record));await f.sync();}finally{await f.close();}}
export type TransferHooks={beforePublish?:()=>Promise<void>;afterPublish?:()=>Promise<void>};
export async function transferState(raw:unknown,rawConfig:unknown,hooks:TransferHooks={}){
 const request=transferRequestSchema.parse(raw),config=validateRuntimeConfig(rawConfig);
 if(request.source===request.target)throw Error('STATE_PATH_REJECTED');
 if(config.statePolicy!=='resume-only')throw Error('CONFIG_REJECTED');
 if(request.mode==='migrate'&&(request.target!==config.statePath||request.baseline||request.baselineSha256))throw Error('TRANSFER_TARGET_REJECTED');
 if(request.mode==='rollback'&&(request.source!==config.statePath||!request.baseline||!request.baselineSha256||request.target===request.baseline||request.source===request.baseline))throw Error('TRANSFER_TARGET_REJECTED');
 await safeParent(request.source);await safeParent(request.target);
 if(request.baseline)await safeParent(request.baseline);
 const record={kind:'mail-mcp-state-transfer-v1' as const,pid:process.pid,id:randomUUID(),source:request.source,target:request.target,sourceSha256:request.sourceSha256,...(request.baseline?{baseline:request.baseline}:{})};
 const owned:string[]=[];let temp:string|undefined;
 try{
  // Same locks as the runtime workflow. Both old and new workers must be stopped for transfer.
  for(const name of [...new Set([request.source,request.target,...(request.baseline?[request.baseline]:[])])].sort()){
   const file=name+'.lock';try{await acquire(file,record);owned.push(file);}catch{throw Error('STATE_LOCKED');}
  }
  const bytes=await readStateBytes(request.source),state=inspectState(bytes,config,request.sourceSha256);
  if(request.mode==='rollback'){
   const baseline=inspectState(await readStateBytes(request.baseline!),config,request.baselineSha256!);verifyLineage(baseline,state);
  }
  try{const existing=await readStateBytes(request.target);if(!existing.equals(bytes))throw Error('TARGET_EXISTS');return {status:'ALREADY_COPIED',sha256:sha(bytes)};}
  catch(e){if(!e||typeof e!=='object'||!('code' in e)||e.code!=='ENOENT')throw e;}
  temp=request.target+'.'+record.id+'.tmp';const f=await open(temp,'wx',0o600);
  try{await f.writeFile(bytes);await f.sync();}finally{await f.close();}
  await hooks.beforePublish?.();
  // Hard-link publication is atomic and cannot overwrite any existing destination.
  await link(temp,request.target);const dir=await open(path.dirname(request.target),'r');try{await dir.sync();}finally{await dir.close();}
  await hooks.afterPublish?.();return {status:'COPIED',sha256:sha(bytes),cursor:state.cursor,pending:state.pending?{deliveryId:state.pending.deliveryId,phase:state.pending.phase}:null};
 }finally{
  if(temp)await unlink(temp).catch(()=>{});
  for(const file of owned.reverse())await unlink(file);
 }
}
const recoverySchema=z.object({source:absolute,target:absolute,sourceSha256:hash,locks:z.array(z.object({path:absolute,sha256:hash}).strict()).min(1).max(3)}).strict();
async function recoverUnlocked(raw:unknown,config:RuntimeConfig){
 const r=recoverySchema.parse(raw);
 if(r.source!==config.statePath&&r.target!==config.statePath)throw Error('TRANSFER_TARGET_REJECTED');
 inspectState(await readStateBytes(r.source),config,r.sourceSha256);
 try{if(sha(await readStateBytes(r.target))!==r.sourceSha256)throw Error('TARGET_EXISTS');}catch(e){if(!e||typeof e!=='object'||!('code' in e)||e.code!=='ENOENT')throw e;}
 let id:string|undefined;const verified:string[]=[];
 for(const lock of r.locks){
  await safeParent(lock.path);const bytes=await readStateBytes(lock.path);if(sha(bytes)!==lock.sha256)throw Error('LOCK_CHANGED');
  const v=lockSchema.parse(JSON.parse(bytes.toString()));if(v.source!==r.source||v.target!==r.target||v.sourceSha256!==r.sourceSha256||id&&id!==v.id)throw Error('LOCK_REJECTED');id=v.id;
  // Never remove an active or foreign runtime lock, even with caller-supplied hashes.
  try{process.kill(v.pid,0);throw Error('LOCK_OWNER_ACTIVE');}catch(e){if(!e||typeof e!=='object'||!('code' in e)||e.code!=='ESRCH')throw e;}
  if(![v.source,v.target,...(v.baseline?[v.baseline]:[])].map(p=>p+'.lock').includes(lock.path))throw Error('LOCK_REJECTED');verified.push(lock.path);
 }
 for(const file of verified)await unlink(file);
 return {status:'DEAD_TRANSFER_LOCKS_REMOVED',count:verified.length};
}

export async function recoverTransferLocks(raw:unknown,rawConfig:unknown){
 const r=recoverySchema.parse(raw),config=validateRuntimeConfig(rawConfig);
 if((r.source!==config.statePath&&r.target!==config.statePath)||new Set(r.locks.map(v=>v.path)).size!==r.locks.length)throw Error('LOCK_REJECTED');
 await safeParent(r.target);
 const guard=r.target+'.recovery.lock';let owned=false;
 try{try{const f=await open(guard,'wx',0o600);owned=true;await f.close();}catch{throw Error('STATE_LOCKED');}return await recoverUnlocked(r,config);}
 finally{if(owned)await unlink(guard);}
}
