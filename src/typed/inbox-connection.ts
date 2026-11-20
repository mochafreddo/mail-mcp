import type {AuthMethod} from './diagnostic-status.ts';
import type {ImapFlowOptions,MailboxLockObject} from 'imapflow';
import { ImapFlow } from 'imapflow';
import { MailError, imapOptions, type MailConfig, type ReadClient } from './mail.ts';
import { authenticationDiagnostic,observeAuthentication,dispatchResponseDiagnostic } from './diagnostic-status.ts';

export type AuthFailure=Readonly<ReturnType<typeof authenticationDiagnostic>&Partial<ReturnType<typeof dispatchResponseDiagnostic>>&{authMethod:AuthMethod;authCommandCount:number}>;
export type DiagnosticSnapshot=Readonly<{attempts:number;authMethod:AuthMethod;authCommandCount:number;failure:AuthFailure|null}>;
export type InboxConnection={
 read<T>(operation:(client:ReadClient)=>Promise<T>):Promise<T>;
 diagnostics():DiagnosticSnapshot;
 close():void;
};
export type ConnectionOptions={config:()=>MailConfig;clientFactory?:(options:ImapFlowOptions)=>ImapFlow};

// One read-only INBOX connection per MCP session: authenticates at most once, never reconnects after close or failure.
export function openInboxConnection({config,clientFactory=o=>new ImapFlow(o)}:ConnectionOptions):InboxConnection {
 let attempts=0,authMethod:AuthMethod='NOT_OBSERVED',authCommandCount=0,stopped=false;
 let failure:AuthFailure|null=null,dispatchDiagnostic:ReturnType<typeof dispatchResponseDiagnostic>|null=null;
 let initializing:Promise<ImapFlow>|undefined,client:ImapFlow|undefined;
 function close(){stopped=true;client?.close();}
 function initialize() {
  if(stopped&&!initializing)throw new MailError('SESSION_CLOSED');
  if(!initializing) initializing=(async()=>{
   const settings=config();if(settings.pass.includes('\0'))throw new MailError('CONFIG_REJECTED');
   const created=clientFactory(imapOptions(settings));client=created;created.on('error',()=>{});
   // Fence every dispatch, including continuations resumed after a timeout.
   const originalExec=Reflect.get(created,'exec');
   if(typeof originalExec==='function'){
    Reflect.set(created,'exec',function(this:unknown,...args:unknown[]){
     if(stopped)throw new MailError('SESSION_CLOSED');
     return Reflect.apply(originalExec,this,args);
    });
   }
   const observed=observeAuthentication(created,method=>{
    if(authCommandCount>=1)throw new MailError('AUTH_ATTEMPT_ALREADY_RESERVED');
    authCommandCount++;authMethod=method;
   },safe=>{dispatchDiagnostic=safe;});
   if(!observed&&created instanceof ImapFlow)throw new MailError('AUTH_OBSERVER_UNAVAILABLE');
   attempts++;
   if(stopped)throw new MailError('SESSION_CLOSED');
   await created.connect();
   if(stopped)throw new MailError('SESSION_CLOSED');
   return created;
  })();
  return initializing;
 }
 async function read<T>(operation:(client:ReadClient)=>Promise<T>):Promise<T> {
  let lock:MailboxLockObject|undefined;let timer:ReturnType<typeof setTimeout>|undefined;
  try {
   return await Promise.race([(async()=>{
    const ready=await initialize();
    if(stopped)throw new MailError('SESSION_CLOSED');
    lock=await ready.getMailboxLock('INBOX',{readOnly:true});
    if(stopped){lock.release();lock=undefined;throw new MailError('SESSION_CLOSED');}
    if(!ready.mailbox||ready.mailbox.readOnly!==true) throw new MailError('READ_ONLY_REQUIRED');
    return await operation(ready as ReadClient);
   })(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{close();reject(new MailError('TIMEOUT'));},30000);})]);
  }catch(error){
   if(error instanceof MailError){close();throw error;}
   // Never forward library/server errors: they can contain passwords, queries or mail data.
   const details=authenticationDiagnostic(error);
   failure=Object.freeze({...details,...(dispatchDiagnostic||{}),authMethod,authCommandCount});
   close();throw new MailError(details.error);
  }finally {clearTimeout(timer);lock?.release();}
 }
 return {read,diagnostics:()=>Object.freeze({attempts,authMethod,authCommandCount,failure}),close};
}
