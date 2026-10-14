import type {MailOptions} from './mail.ts';
import { LocalMail } from '../local-mail.js';
import { MailError, summary } from '../mail.js';
import { z } from 'zod';
import { cursorSchema } from '../mail-protocol.js';
export { uid,cursorSchema } from '../mail-protocol.js';
export const PAGE_UID_SPAN=200;
export class CatchupMail extends LocalMail {
  receivedAfter?:string;
  async baseline() {
    return this.session('INBOX',async client=>{
      const next=Number(client.mailbox.uidNext);
      if(!Number.isSafeInteger(next)||next<1||next>4294967296) throw new MailError('IMAP_UNAVAILABLE');
      const upperUid=next-1;
      return {mailbox:'INBOX',uidValidity:String(client.mailbox.uidValidity),messages:[],baseline:true,
        cursor:{uidValidity:String(client.mailbox.uidValidity),afterUid:upperUid,upperUid},hasMore:false};
    });
  }
  async page(raw:unknown,{refreshSnapshot=false}={}) {
    const cursor=cursorSchema.parse(raw);
    if(refreshSnapshot && cursor.afterUid!==cursor.upperUid) throw new MailError('CURSOR_REJECTED');
    return this.session('INBOX',async client=>{
      if(String(client.mailbox.uidValidity)!==cursor.uidValidity) throw new MailError('UIDVALIDITY_RESET_REQUIRED');
      const next=Number(client.mailbox.uidNext);
      if(!Number.isSafeInteger(next)||next<1||next>4294967296) throw new MailError('IMAP_UNAVAILABLE');
      const upperUid=refreshSnapshot ? next-1 : cursor.upperUid;
      if(cursor.afterUid>upperUid || upperUid>=next) throw new MailError('CURSOR_REJECTED');
      const end=Math.min(upperUid,cursor.afterUid+PAGE_UID_SPAN);
      let range=end===cursor.afterUid?null:`${cursor.afterUid+1}:${end}`;
      if(range && this.receivedAfter){
        // IMAP SINCE has only day precision. Inspect INTERNALDATE (server receipt time),
        // then fetch headers only for messages at/after the exact UTC midnight instant.
        const dates=await client.fetchAll(range,{internalDate:true},{uid:true});
        if(dates.length>PAGE_UID_SPAN||dates.some(m=>!Number.isInteger(m.uid)||m.uid<=cursor.afterUid||m.uid>end||!(m.internalDate instanceof Date)||!Number.isFinite(m.internalDate.getTime())))throw new MailError('RECEIVED_DATE_REQUIRED');
        range=dates.filter(m=>(m.internalDate as Date).getTime()>=Date.parse(this.receivedAfter!)).map(m=>m.uid).join(',')||null;
      }
      const rows=range?await client.fetchAll(range,{envelope:true,flags:true,size:true,internalDate:true},{uid:true}):[];
      if(rows.length>PAGE_UID_SPAN || rows.some(m=>!Number.isInteger(m.uid)||m.uid<=cursor.afterUid||m.uid>end)) throw new MailError('CURSOR_REJECTED');
      const messages=rows.sort((a,b)=>a.uid-b.uid).map(m=>({...summary(m),receivedAt:m.internalDate instanceof Date?m.internalDate.toISOString():null}));
      if(new Set(messages.map(m=>m.uid)).size!==messages.length) throw new MailError('CURSOR_REJECTED');
      return {mailbox:'INBOX',uidValidity:cursor.uidValidity,messages,
        window:{uidValidity:cursor.uidValidity,afterUid:cursor.afterUid,upperUid:end},
        nextCursor:{uidValidity:cursor.uidValidity,afterUid:end,upperUid},hasMore:end<upperUid};
    });
  }
  async windowBody(input:{window:unknown;uid:number;uidValidity:string}) {
    const cursor=cursorSchema.parse(input.window);
    if(cursor.upperUid-cursor.afterUid>PAGE_UID_SPAN || !Number.isInteger(input.uid) || input.uid<=cursor.afterUid || input.uid>cursor.upperUid || input.uidValidity!==cursor.uidValidity) throw new MailError('CURSOR_REJECTED');
    return this.textOnly({uid:input.uid,uidValidity:cursor.uidValidity});
  }
}
