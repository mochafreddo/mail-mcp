import type {SearchObject} from 'imapflow';
import { MailError, summary, schemas } from './mail.ts';
import type { InboxConnection } from './inbox-connection.ts';
import { readTextBody } from './catchup-read.ts';

// Diagnostic recent reads: only the latest at most five INBOX messages. Not part of the backend payload.
export function recentRead(connection:Pick<InboxConnection,'read'>) {
 async function latest(limit=3) {
  if (!Number.isInteger(limit) || limit<1 || limit>5) throw new MailError('LOCAL_INPUT_REJECTED');
  return connection.read(async client=>{
   const count=client.mailbox.exists;
   if (!Number.isInteger(count) || count<0) throw new MailError('IMAP_UNAVAILABLE');
   const uidValidity=String(client.mailbox.uidValidity);
   if (!count) return {mailbox:'INBOX',uidValidity,messages:[]};
   // Only the last at most five sequence positions; never SEARCH ALL or fetch every UID.
   const rows=await client.fetchAll(`${Math.max(1,count-limit+1)}:${count}`,{envelope:true,flags:true,size:true},{uid:false});
   return {mailbox:'INBOX',uidValidity,messages:rows.sort((a,b)=>b.uid-a.uid).slice(0,limit).map(summary)};
  });
 }
 async function recentSearch(filters:unknown,limit=3) {
  const parsed=schemas.search.parse({filters,limit});
  const recent=await latest(limit);
  if (!recent.messages.length) return recent;
  return connection.read(async client=>{
   if (String(client.mailbox.uidValidity)!==recent.uidValidity) throw new MailError('STALE_UID');
   const q:SearchObject={uid:recent.messages.map(m=>m.uid).join(',')};
   for (const k of ['from','subject','text'] as const) if (parsed.filters[k]) q[k]=parsed.filters[k];
   if (parsed.filters.since) q.since=new Date(`${parsed.filters.since}T00:00:00Z`);
   if (parsed.filters.before) q.before=new Date(`${parsed.filters.before}T00:00:00Z`);
   if (parsed.filters.unread!==undefined) q.seen=!parsed.filters.unread;
   const found=new Set((await client.search(q,{uid:true}))||[]);
   return {...recent,messages:recent.messages.filter(m=>found.has(m.uid)),searchScope:`latest ${limit} INBOX messages only`};
  });
 }
 async function recentBody(input:unknown) {
  const parsed=schemas.fetch.parse(input);
  if (parsed.mailbox!=='INBOX') throw new MailError('MAILBOX_NOT_ALLOWED');
  const recent=await latest(5);
  if (recent.uidValidity!==parsed.uidValidity) throw new MailError('STALE_UID');
  if (!recent.messages.some(m=>m.uid===parsed.uid)) throw new MailError('OUTSIDE_RECENT_WINDOW');
  return connection.read(client=>readTextBody(client,parsed.uid,parsed.uidValidity));
 }
 return {latest,recentSearch,recentBody};
}
