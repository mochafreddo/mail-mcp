import {z} from 'zod';
import {createHash} from 'node:crypto';
import type {RuntimeConfig} from './runtime-config.ts';
export const uid=z.number().int().min(0).max(4294967295);
export const cursorSchema=z.object({uidValidity:z.string().regex(/^[1-9][0-9]{0,19}$/),afterUid:uid,upperUid:uid}).strict().refine(c=>c.afterUid<=c.upperUid,'Invalid cursor bounds');
type UidBounds=Pick<z.infer<typeof cursorSchema>,'afterUid'|'upperUid'>;
export const PAGE_UID_SPAN=200;
export const isBoundedUidWindow=({afterUid,upperUid}:UidBounds)=>upperUid-afterUid<=PAGE_UID_SPAN;
export const uidInWindow=(value:number,{afterUid,upperUid}:UidBounds)=>Number.isInteger(value)&&value>afterUid&&value<=upperUid;
export const mailDeliveryId=(account:string,uidValidity:string,uid:number)=>
  createHash('sha256').update(JSON.stringify([account,uidValidity,uid])).digest('hex');
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const positive=z.number().int().min(1).max(4294967295);
const pending=z.object({uid:positive,window:cursorSchema,deliveryId:hash,dedupKey:hash.nullable(),phase:z.enum(['ready','uncertain'])}).strict();
export function createStateSchema(config:RuntimeConfig){
return z.object({version:z.literal(2),account:z.literal(config.accountId),mailbox:z.literal('INBOX'),startBoundary:z.object({date:z.literal(config.startBoundary.date),timeZone:z.literal(config.startBoundary.timeZone),utc:z.literal(config.startBoundary.utc)}).strict(),cursor:cursorSchema.refine(c=>c.uidValidity===config.expectedUidValidity,'UIDVALIDITY mismatch').nullable(),pending:pending.nullable(),delivered:z.array(hash).max(2000),accepted:z.array(z.object({deliveryId:hash,acceptanceRefHash:hash}).strict()).max(2000)}).strict().superRefine((s,c)=>{
  if(new Set(s.delivered).size!==s.delivered.length||new Set(s.accepted.map(r=>r.deliveryId)).size!==s.accepted.length)c.addIssue({code:'custom',message:'Duplicate history'});
  if(s.pending&&s.cursor&&(s.pending.deliveryId!==mailDeliveryId(s.account,s.cursor.uidValidity,s.pending.uid)||s.accepted.some(r=>r.deliveryId===s.pending?.deliveryId)||(s.pending.dedupKey&&s.delivered.includes(s.pending.dedupKey))))c.addIssue({code:'custom',message:'Invalid pending identity or already delivered'});
  if(s.pending&&(!s.cursor||s.pending.window.uidValidity!==s.cursor.uidValidity||s.pending.uid<=s.cursor.afterUid||!uidInWindow(s.pending.uid,s.pending.window)||!isBoundedUidWindow(s.pending.window)||s.pending.window.upperUid>s.cursor.upperUid))c.addIssue({code:'custom',message:'Invalid pending bounds'});
});
}
export type MailboxState=import('zod').infer<ReturnType<typeof createStateSchema>>;
