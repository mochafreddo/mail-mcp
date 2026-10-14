import type {MailboxLockObject} from 'imapflow';
import type {MailOptions,ReadClient} from './mail.ts';
import {errorField} from './external-errors.ts';
import { ImapFlow } from 'imapflow';
import { LocalMail } from '../local-mail.js';
import { MailError, imapOptions } from '../mail.js';
import { accountConfig } from '../accounts.js';
import { authenticationDiagnostic } from '../diagnostic-status.js';

export type DiagnosticOptions=MailOptions&{account:string;reserveAttempt?:()=>Promise<void>};
export class SingleSessionMail extends LocalMail {
  reserveAttempt:()=>Promise<void>;
  attempts:number;
  diagnostic:(ReturnType<typeof authenticationDiagnostic>&{taggedStatus:string})|null;
  initializing?:Promise<ImapFlow>;
  client?:ImapFlow;
  constructor({account,config=()=>accountConfig(account),clientFactory=o=>new ImapFlow(o),reserveAttempt=async()=>{}}:DiagnosticOptions) {
    super({config,clientFactory});this.reserveAttempt=reserveAttempt;this.attempts=0;this.diagnostic=null;
  }
  initialize() {
    if(!this.initializing) this.initializing=(async()=>{
      const config=this.config();this.client=this.clientFactory(imapOptions(config));this.client.on('error',()=>{});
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
      if(error instanceof MailError) throw error;
      const details=authenticationDiagnostic(error);
      this.diagnostic={...details,taggedStatus:errorField(error,'responseStatus')==='NO'?'NO':errorField(error,'responseStatus')==='BAD'?'BAD':'UNCLASSIFIED'};
      this.close();throw new MailError(details.error);
    }finally {clearTimeout(timer);lock?.release();}
  }
  close(){this.client?.close();}
}
