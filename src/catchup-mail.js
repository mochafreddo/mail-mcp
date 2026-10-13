import { LocalMail } from './local-mail.js';
import { MailError, summary } from './mail.js';
import { z } from 'zod';
export const uid=z.number().int().min(0).max(4294967295);
export const cursorSchema=z.object({uidValidity:z.string().regex(/^[1-9][0-9]{0,19}$/),afterUid:uid,upperUid:uid}).strict()
  .refine(c=>c.afterUid<=c.upperUid,'Invalid cursor bounds');
export const PAGE_UID_SPAN=200;
export class CatchupMail extends LocalMail {
  async baseline() {
    return this.session('INBOX',async client=>{
      const next=Number(client.mailbox.uidNext);
      if(!Number.isSafeInteger(next)||next<1||next>4294967296) throw new MailError('IMAP_UNAVAILABLE');
      const upperUid=next-1;
      return {mailbox:'INBOX',uidValidity:String(client.mailbox.uidValidity),messages:[],baseline:true,
        cursor:{uidValidity:String(client.mailbox.uidValidity),afterUid:upperUid,upperUid},hasMore:false};
    });
  }
  async page(raw,{refreshSnapshot=false}={}) {
    const cursor=cursorSchema.parse(raw);
    if(refreshSnapshot && cursor.afterUid!==cursor.upperUid) throw new MailError('CURSOR_REJECTED');
    return this.session('INBOX',async client=>{
      if(String(client.mailbox.uidValidity)!==cursor.uidValidity) throw new MailError('UIDVALIDITY_RESET_REQUIRED');
      const next=Number(client.mailbox.uidNext);
      if(!Number.isSafeInteger(next)||next<1||next>4294967296) throw new MailError('IMAP_UNAVAILABLE');
      const upperUid=refreshSnapshot ? next-1 : cursor.upperUid;
      if(cursor.afterUid>upperUid || upperUid>=next) throw new MailError('CURSOR_REJECTED');
      const end=Math.min(upperUid,cursor.afterUid+PAGE_UID_SPAN);
      const rows=end===cursor.afterUid?[]:await client.fetchAll(`${cursor.afterUid+1}:${end}`,{envelope:true,flags:true,size:true},{uid:true});
      if(rows.length>PAGE_UID_SPAN || rows.some(m=>!Number.isInteger(m.uid)||m.uid<=cursor.afterUid||m.uid>end)) throw new MailError('CURSOR_REJECTED');
      const messages=rows.sort((a,b)=>a.uid-b.uid).map(summary);
      if(new Set(messages.map(m=>m.uid)).size!==messages.length) throw new MailError('CURSOR_REJECTED');
      return {mailbox:'INBOX',uidValidity:cursor.uidValidity,messages,
        window:{uidValidity:cursor.uidValidity,afterUid:cursor.afterUid,upperUid:end},
        nextCursor:{uidValidity:cursor.uidValidity,afterUid:end,upperUid},hasMore:end<upperUid};
    });
  }
  async windowBody(input) {
    const cursor=cursorSchema.parse(input.window);
    if(cursor.upperUid-cursor.afterUid>PAGE_UID_SPAN || !Number.isInteger(input.uid) || input.uid<=cursor.afterUid || input.uid>cursor.upperUid || input.uidValidity!==cursor.uidValidity) throw new MailError('CURSOR_REJECTED');
    return this.textOnly({uid:input.uid,uidValidity:cursor.uidValidity});
  }
}
