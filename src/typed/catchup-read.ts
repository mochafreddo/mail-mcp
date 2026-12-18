import type {FetchMessageObject} from 'imapflow';
import { MailError, readTextBody, summary, type ReadClient } from './mail.ts';
import type { InboxConnection, SelectionEvidence } from './inbox-connection.ts';
import { cursorSchema,START_BOUNDARY,RECEIPT_START_MS,RUNTIME_CONFIG } from './mail-protocol.ts';
import { PAGE_UID_SPAN,isBoundedUidWindow,uidInWindow } from './state-contract.ts';
import { ContinuityError } from './external-errors.ts';
export { PAGE_UID_SPAN } from './state-contract.ts';

function receivedDate(message:Pick<FetchMessageObject,'internalDate'>):Date {
 const date=message.internalDate;
 if(!(date instanceof Date)||!Number.isFinite(date.getTime()))throw new MailError('RECEIVED_DATE_REQUIRED');
 return date;
}
const insideReceiptBoundary=(date:Date)=>date.getTime()>=RECEIPT_START_MS;

function upperBound(client:ReadClient,cursor:ReturnType<typeof cursorSchema.parse>,refreshSnapshot:boolean,evidence:SelectionEvidence){
 const uidValidityMatches=client.mailbox.uidValidity==null?null:String(client.mailbox.uidValidity)===cursor.uidValidity;
 const fail=(code:string)=>{
  throw new ContinuityError(code,{...evidence,uidValidityMatches,afterUid:cursor.afterUid,upperUid:cursor.upperUid});
 };
 if(!uidValidityMatches)fail('UIDVALIDITY_RESET_REQUIRED');
 const next=Number(client.mailbox.uidNext);
 if(!Number.isSafeInteger(next)||next<1||next>4294967296)fail('IMAP_UNAVAILABLE');
 const upperUid=refreshSnapshot?next-1:cursor.upperUid;
 if(cursor.afterUid>upperUid||upperUid>=next)fail('CURSOR_REJECTED');
 return upperUid;
}

export function catchupRead(connection:Pick<InboxConnection,'read'>) {
 async function inspect() {
  return connection.read(async (c,evidence)=>{
   if(String(c.mailbox.uidValidity)!==RUNTIME_CONFIG.expectedUidValidity){
    throw new ContinuityError('UIDVALIDITY_RESET_REQUIRED',{...evidence,uidValidityMatches:c.mailbox.uidValidity==null?null:false});
   }
   return {mailbox:'INBOX',continuity:{...evidence,uidValidityMatches:true},uidValidity:String(c.mailbox.uidValidity),uidNext:Number(c.mailbox.uidNext),startBoundary:{...START_BOUNDARY}};
  });
 }
 async function page(raw:unknown,{refreshSnapshot=false,requireComplete=false}={}) {
  const cursor=cursorSchema.parse(raw);
  if(refreshSnapshot && cursor.afterUid!==cursor.upperUid) throw new MailError('CURSOR_REJECTED');
  return connection.read(async (client,evidence)=>{
   const upperUid=upperBound(client,cursor,refreshSnapshot,evidence);
   const end=Math.min(upperUid,cursor.afterUid+PAGE_UID_SPAN);
   const window={uidValidity:cursor.uidValidity,afterUid:cursor.afterUid,upperUid:end};
   const eligible=new Set<number>();
   if(end>cursor.afterUid){
    // IMAP SINCE has only day precision. Inspect INTERNALDATE first, then fetch headers only inside the receipt boundary.
    const range=`${cursor.afterUid+1}:${end}`;
    const dates=await client.fetchAll(range,{internalDate:true},{uid:true});
    if(dates.length>PAGE_UID_SPAN||dates.some(m=>!uidInWindow(m.uid,window)))throw new MailError('RECEIVED_DATE_REQUIRED');
    for(const m of dates)if(insideReceiptBoundary(receivedDate(m)))eligible.add(m.uid);
   }
   const rows=eligible.size?await client.fetchAll([...eligible].join(','),{envelope:true,flags:true,size:true,internalDate:true},{uid:true}):[];
   if(rows.length>PAGE_UID_SPAN || rows.some(m=>!uidInWindow(m.uid,window))) throw new MailError('CURSOR_REJECTED');
   if(requireComplete&&(rows.length!==eligible.size||rows.some(m=>!eligible.has(m.uid)||!m.envelope||!m.flags))){
    throw new MailError('IMAP_UNAVAILABLE');
   }
   const messages=rows.sort((a,b)=>a.uid-b.uid).map(m=>{
    const date=receivedDate(m);
    if(!insideReceiptBoundary(date))throw new MailError('OUTSIDE_START_BOUNDARY');
    return {...summary(m),receivedAt:date.toISOString()};
   });
   if(new Set(messages.map(m=>m.uid)).size!==messages.length) throw new MailError('CURSOR_REJECTED');
   return {mailbox:'INBOX',uidValidity:cursor.uidValidity,messages,window,
    nextCursor:{uidValidity:cursor.uidValidity,afterUid:end,upperUid},hasMore:end<upperUid};
  });
 }
 async function windowBody(input:{window:unknown;uid:number;uidValidity:string;snapshotUpperUid?:number}) {
  const cursor=cursorSchema.parse(input.window);
  const upperUid=input.snapshotUpperUid??cursor.upperUid;
  if(!isBoundedUidWindow(cursor)||!uidInWindow(input.uid,cursor)||input.uidValidity!==cursor.uidValidity||upperUid<cursor.upperUid)throw new MailError('CURSOR_REJECTED');
  return connection.read(async (client,evidence)=>{
   upperBound(client,{...cursor,upperUid},false,evidence);
   const m=await client.fetchOne(input.uid,{internalDate:true},{uid:true});
   if(!m||m.uid!==input.uid)throw new MailError('NOT_FOUND');
   if(!insideReceiptBoundary(receivedDate(m)))throw new MailError('OUTSIDE_START_BOUNDARY');
   return readTextBody(client,input.uid,input.uidValidity);
  });
 }
 return {inspect,page,windowBody};
}
