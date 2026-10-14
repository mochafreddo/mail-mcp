import {accountConfig} from './accounts.ts';
import type {z} from 'zod';
import {backendSchemas} from './backend-protocol.ts';
import { SingleAccountMail } from '../mailbox-runtime.js';
import { MailError } from '../mail.js';
import { PUBLIC_ACCOUNT,START_BOUNDARY,RUNTIME_CONFIG } from '../mail-protocol.js';
export class FixedBackendMail extends SingleAccountMail {
 constructor(){super({config:()=>accountConfig(PUBLIC_ACCOUNT)});}
 async inspect(){return this.session('INBOX',async c=>{if(String(c.mailbox.uidValidity)!==RUNTIME_CONFIG.expectedUidValidity)throw new MailError('UIDVALIDITY_RESET_REQUIRED');return {mailbox:'INBOX',uidValidity:String(c.mailbox.uidValidity),uidNext:Number(c.mailbox.uidNext),startBoundary:{...START_BOUNDARY}};});}
 async windowBody(input:z.output<typeof backendSchemas.fetch>){
  // Caller window is validated at the protocol boundary. Date is enforced again before any body fetch.
  await this.session('INBOX',async c=>{
   if(String(c.mailbox.uidValidity)!==input.uidValidity)throw new MailError('UIDVALIDITY_RESET_REQUIRED');
   const m=await c.fetchOne(input.uid,{internalDate:true},{uid:true});
   if(!m||m.uid!==input.uid)throw new MailError('NOT_FOUND');
   if(!(m.internalDate instanceof Date)||!Number.isFinite(m.internalDate.getTime()))throw new MailError('RECEIVED_DATE_REQUIRED');
   if(m.internalDate.getTime()<Date.parse(START_BOUNDARY.utc))throw new MailError('OUTSIDE_START_BOUNDARY');
  });
  return super.windowBody(input);
 }
}
