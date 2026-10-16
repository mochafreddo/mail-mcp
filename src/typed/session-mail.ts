import type {AuthMethod} from './diagnostic-status.ts';
import type {MailboxLockObject} from 'imapflow';
import type {MailOptions,ReadClient} from './mail.ts';
import { ImapFlow } from 'imapflow';
import { LocalMail } from '../local-mail.js';
import { MailError, imapOptions } from '../mail.js';
import { accountConfig } from '../accounts.js';
import { authenticationDiagnostic,observeAuthentication,dispatchResponseDiagnostic } from '../diagnostic-status.js';

export type DiagnosticOptions=MailOptions&{account:string;reserveAttempt?:()=>Promise<void>};
export class SingleSessionMail extends LocalMail {
  reserveAttempt:()=>Promise<void>;
  attempts:number;
  diagnostic:(ReturnType<typeof authenticationDiagnostic>&{authMethod:AuthMethod;authCommandCount:number})|null;
  authMethod:AuthMethod='NOT_OBSERVED';
  authCommandCount=0;
  dispatchDiagnostic:ReturnType<typeof dispatchResponseDiagnostic>|null=null;
  initializing?:Promise<ImapFlow>;
  client?:ImapFlow;
  constructor({account,config=()=>accountConfig(account),clientFactory=o=>new ImapFlow(o),reserveAttempt=async()=>{}}:DiagnosticOptions) {
    super({config,clientFactory});this.reserveAttempt=reserveAttempt;this.attempts=0;this.diagnostic=null;
  }
  initialize() {
    if(!this.initializing) this.initializing=(async()=>{
      const config=this.config();if(config.pass.includes('\0'))throw new MailError('CONFIG_REJECTED');
      this.client=this.clientFactory(imapOptions(config));this.client.on('error',()=>{});
      const observed=observeAuthentication(this.client,method=>{
        if(this.authCommandCount>=1)throw new MailError('AUTH_ATTEMPT_ALREADY_RESERVED');
        this.authCommandCount++;this.authMethod=method;
      },safe=>{this.dispatchDiagnostic=safe;});
      if(!observed&&this.client instanceof ImapFlow)throw new MailError('AUTH_OBSERVER_UNAVAILABLE');
      await this.reserveAttempt();this.attempts++;
      await this.client.connect();
      return this.client;
    })();
    return this.initializing;
  }
  async session<T>(mailbox:string,operation:(client:ReadClient)=>Promise<T>):Promise<T> {
    if(mailbox!=='INBOX') throw new MailError('MAILBOX_NOT_ALLOWED');
    let lock:MailboxLockObject|undefined;let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      return await Promise.race([(async()=>{
        const client=await this.initialize();
        lock=await client.getMailboxLock('INBOX',{readOnly:true});
        if(!client.mailbox||client.mailbox.readOnly!==true) throw new MailError('READ_ONLY_REQUIRED');
        return await operation(client as ReadClient);
      })(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{this.close();reject(new MailError('TIMEOUT'));},30000);})]);
    }catch(error){
      if(error instanceof MailError){this.close();throw error;}
      const details=authenticationDiagnostic(error);
      this.diagnostic={...details,...(this.dispatchDiagnostic||{}),authMethod:this.authMethod,authCommandCount:this.authCommandCount};
      this.close();throw new MailError(details.error);
    }finally {clearTimeout(timer);lock?.release();}
  }
  close(){this.client?.close();}
}
