import type {AuthMethod} from './diagnostic-status.ts';
import type {ImapFlowOptions,MailboxLockObject} from 'imapflow';
import { ImapFlow } from 'imapflow';
import { MailError, imapOptions, type MailConfig, type ReadClient } from './mail.ts';
import { authenticationDiagnostic,observeAuthentication,dispatchResponseDiagnostic,type ExamineResponse } from './diagnostic-status.ts';
import { ContinuityError,type ContinuityEvidence } from './external-errors.ts';

export type AuthFailure=Readonly<ReturnType<typeof authenticationDiagnostic>&Partial<ReturnType<typeof dispatchResponseDiagnostic>>&{authMethod:AuthMethod;authCommandCount:number}>;
export type DiagnosticSnapshot=Readonly<{attempts:number;authMethod:AuthMethod;authCommandCount:number;failure:AuthFailure|null}>;
export type SelectionEvidence=Omit<ContinuityEvidence,'afterUid'|'upperUid'|'uidValidityMatches'>;
type ReadOperation<T>=(client:ReadClient,evidence:SelectionEvidence)=>Promise<T>;
export type InboxConnection={
 read<T>(operation:ReadOperation<T>):Promise<T>;
 diagnostics():DiagnosticSnapshot;
 close():void;
};
export type ConnectionOptions={config:()=>MailConfig;clientFactory?:(options:ImapFlowOptions)=>ImapFlow;onAuthenticated?:()=>void};

function refuseDispatchAfterClose(client:ImapFlow,closed:()=>boolean){
 const originalExec=Reflect.get(client,'exec');
 if(typeof originalExec!=='function')return;
 Reflect.set(client,'exec',function(this:unknown,...args:unknown[]){
  if(closed())throw new MailError('SESSION_CLOSED');
  return Reflect.apply(originalExec,this,args);
 });
}

export function openInboxConnection({config,clientFactory=o=>new ImapFlow(o),onAuthenticated}:ConnectionOptions):InboxConnection {
 let attempts=0,authMethod:AuthMethod='NOT_OBSERVED',authCommandCount=0,stopped=false;
 let failure:AuthFailure|null=null,dispatchDiagnostic:ReturnType<typeof dispatchResponseDiagnostic>|null=null;
 let examine:ExamineResponse={};
 let initializing:Promise<ImapFlow>|undefined,client:ImapFlow|undefined;
 function close(){stopped=true;client?.close();}
 function initialize() {
  if(stopped&&!initializing)throw new MailError('SESSION_CLOSED');
  if(!initializing) initializing=(async()=>{
   const settings=config();if(settings.pass.includes('\0'))throw new MailError('CONFIG_REJECTED');
   const created=clientFactory(imapOptions(settings));client=created;created.on('error',()=>{});
   refuseDispatchAfterClose(created,()=>stopped);
   const observed=observeAuthentication(created,method=>{
    if(authCommandCount>=1)throw new MailError('AUTH_ATTEMPT_ALREADY_RESERVED');
    authCommandCount++;authMethod=method;
   },safe=>{dispatchDiagnostic=safe;},response=>{examine=response;});
   if(!observed&&created instanceof ImapFlow)throw new MailError('AUTH_OBSERVER_UNAVAILABLE');
   attempts++;
   if(stopped)throw new MailError('SESSION_CLOSED');
   await created.connect();
   if(stopped)throw new MailError('SESSION_CLOSED');
   if(authCommandCount===1)onAuthenticated?.();
   return created;
  })();
  return initializing;
 }
 async function read<T>(operation:ReadOperation<T>):Promise<T> {
  let lock:MailboxLockObject|undefined;let timer:ReturnType<typeof setTimeout>|undefined;
  try {
   return await Promise.race([(async()=>{
    const ready=await initialize();
    if(stopped)throw new MailError('SESSION_CLOSED');
    lock=await ready.getMailboxLock('INBOX',{readOnly:true});
    if(stopped){lock.release();lock=undefined;throw new MailError('SESSION_CLOSED');}
    if(!ready.mailbox||ready.mailbox.readOnly!==true) throw new MailError('READ_ONLY_REQUIRED');
    const uidNext=ready.mailbox.uidNext,responseUidNext=Number(examine.uidNext);
    const responseGeneration=examine.uidValidity?BigInt(examine.uidValidity):null;
    return await operation(ready as ReadClient,{
     uidNext:typeof uidNext==='number'&&Number.isInteger(uidNext)&&uidNext>=1&&uidNext<=4294967296?uidNext:null,
     responseUidNext:Number.isInteger(responseUidNext)&&responseUidNext>=1&&responseUidNext<=4294967296?responseUidNext:null,
     responseUidValidityMatches:responseGeneration&&ready.mailbox.uidValidity?responseGeneration===ready.mailbox.uidValidity:null,
     authCommandCount
    });
   })(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{close();reject(new MailError('TIMEOUT'));},30000);})]);
  }catch(error){
   if(error instanceof MailError||error instanceof ContinuityError){close();throw error;}
   const details=authenticationDiagnostic(error);
   failure=Object.freeze({...details,...(dispatchDiagnostic||{}),authMethod,authCommandCount});
   close();throw new MailError(details.error);
  }finally {clearTimeout(timer);lock?.release();}
 }
 return {read,diagnostics:()=>Object.freeze({attempts,authMethod,authCommandCount,failure}),close};
}
