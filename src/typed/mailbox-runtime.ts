import type {MailOptions,ReadClient} from './mail.ts';
import { CatchupMail } from '../catchup-mail.js';
import { SingleSessionMail } from '../session-mail.js';
import { PUBLIC_ACCOUNT,START_BOUNDARY } from '../mail-protocol.js';
export { PUBLIC_ACCOUNT,START_BOUNDARY } from '../mail-protocol.js';
// All page/body operations in one MCP session share one memoized authentication.
export class SingleAccountMail extends CatchupMail {
  connection:SingleSessionMail;
  constructor(options:MailOptions={}) {super(options);this.receivedAfter=START_BOUNDARY.utc;this.connection=new SingleSessionMail({...options,account:PUBLIC_ACCOUNT,reserveAttempt:async()=>{}});}
  session<T>(mailbox:string,operation:(client:ReadClient)=>Promise<T>):Promise<T>{return this.connection.session(mailbox,operation);}
  close(){this.connection.close();}
}
