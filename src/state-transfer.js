import {readRuntimeConfig} from './typed/runtime-config.ts';
import {inspectState,transferState,recoverTransferLocks,readStateBytes} from './typed/state-transfer.ts';
import {z} from 'zod';
try{
 let text='';for await(const c of process.stdin){text+=c;if(Buffer.byteLength(text)>16384)throw Error('INPUT_REJECTED');}
 const raw=JSON.parse(text),config=readRuntimeConfig();let result;
 if(raw.mode==='verify'){
  const r=z.object({mode:z.literal('verify'),source:z.string().startsWith('/'),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(raw);
  // Pure validation only; verification does not create locks or write source/target files.
  const state=inspectState(await readStateBytes(r.source),config,r.sourceSha256);result={status:'VERIFIED',cursor:state.cursor,pendingPhase:state.pending?.phase||null};
 }else if(raw.mode==='recover'){
  const {mode,...request}=raw;result=await recoverTransferLocks(request,config);
 }else result=await transferState(raw,config);
 process.stdout.write(JSON.stringify(result)+'\n');
}catch(e){const safe=new Set(['CONFIG_REQUIRED','CONFIG_REJECTED','SOURCE_CHANGED','STATE_REJECTED','STATE_PATH_REJECTED','STATE_LOCKED','TRANSFER_TARGET_REJECTED','TARGET_EXISTS','ROLLBACK_HISTORY_REJECTED','LOCK_CHANGED','LOCK_REJECTED','LOCK_OWNER_ACTIVE','EXPLICIT_START_REQUIRED']);process.stdout.write(JSON.stringify({error:safe.has(e?.message)?e.message:'TRANSFER_REJECTED'})+'\n');process.exitCode=1;}
