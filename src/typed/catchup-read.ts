import type {FetchMessageObject} from 'imapflow';
import { MailError, readTextBody, summary } from './mail.ts';
import type { InboxConnection } from './inbox-connection.ts';
import { cursorSchema,START_BOUNDARY,RUNTIME_CONFIG } from './mail-protocol.ts';
export const PAGE_UID_SPAN=200;

function receivedDate(message:Pick<FetchMessageObject,'internalDate'>):Date {
 const date=message.internalDate;
 if(!(date instanceof Date)||!Number.isFinite(date.getTime()))throw new MailError('RECEIVED_DATE_REQUIRED');
 return date;
}
const insideReceiptBoundary=(date:Date)=>date.getTime()>=Date.parse(START_BOUNDARY.utc);

export function catchupRead(connection:Pick<InboxConnection,'read'>) {
 async function inspect() {
  return connection.read(async c=>{
   if(String(c.mailbox.uidValidity)!==RUNTIME_CONFIG.expectedUidValidity)throw new MailError('UIDVALIDITY_RESET_REQUIRED');
   return {mailbox:'INBOX',uidValidity:String(c.mailbox.uidValidity),uidNext:Number(c.mailbox.uidNext),startBoundary:{...START_BOUNDARY}};
  });
 }
 async function page(raw:unknown,{refreshSnapshot=false}={}) {
  const cursor=cursorSchema.parse(raw);
  if(refreshSnapshot && cursor.afterUid!==cursor.upperUid) throw new MailError('CURSOR_REJECTED');
  return connection.read(async client=>{
   if(String(client.mailbox.uidValidity)!==cursor.uidValidity) throw new MailError('UIDVALIDITY_RESET_REQUIRED');
   const next=Number(client.mailbox.uidNext);
   if(!Number.isSafeInteger(next)||next<1||next>4294967296) throw new MailError('IMAP_UNAVAILABLE');
   const upperUid=refreshSnapshot ? next-1 : cursor.upperUid;
   if(cursor.afterUid>upperUid || upperUid>=next) throw new MailError('CURSOR_REJECTED');
   const end=Math.min(upperUid,cursor.afterUid+PAGE_UID_SPAN);
   let range=end===cursor.afterUid?null:`${cursor.afterUid+1}:${end}`;
   if(range){
    // IMAP SINCE has only day precision. Inspect INTERNALDATE first, then fetch headers only inside the receipt boundary.
    const dates=await client.fetchAll(range,{internalDate:true},{uid:true});
    if(dates.length>PAGE_UID_SPAN||dates.some(m=>!Number.isInteger(m.uid)||m.uid<=cursor.afterUid||m.uid>end))throw new MailError('RECEIVED_DATE_REQUIRED');
    range=dates.filter(m=>insideReceiptBoundary(receivedDate(m))).map(m=>m.uid).join(',')||null;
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
 async function windowBody(input:{window:unknown;uid:number;uidValidity:string}) {
  const cursor=cursorSchema.parse(input.window);
  if(cursor.upperUid-cursor.afterUid>PAGE_UID_SPAN || !Number.isInteger(input.uid) || input.uid<=cursor.afterUid || input.uid>cursor.upperUid || input.uidValidity!==cursor.uidValidity) throw new MailError('CURSOR_REJECTED');
  return connection.read(async client=>{
   if(String(client.mailbox.uidValidity)!==input.uidValidity)throw new MailError('UIDVALIDITY_RESET_REQUIRED');
   const m=await client.fetchOne(input.uid,{internalDate:true},{uid:true});
   if(!m||m.uid!==input.uid)throw new MailError('NOT_FOUND');
   if(!insideReceiptBoundary(receivedDate(m)))throw new MailError('OUTSIDE_START_BOUNDARY');
   return readTextBody(client,input.uid,input.uidValidity);
  });
 }
 return {inspect,page,windowBody};
}
