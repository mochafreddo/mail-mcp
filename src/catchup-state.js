import { createHash } from 'node:crypto';
import { z } from 'zod';
import { cursorSchema } from './catchup-mail.js';
import { ACCOUNTS } from './accounts.js';
export const stateSchema=z.object({version:z.literal(1),accounts:z.partialRecord(z.enum(Object.keys(ACCOUNTS)),z.object({
  mailbox:z.literal('INBOX'),cursor:cursorSchema,baselineEstablishedAt:z.string().datetime(),
  pending:z.array(z.object({uid:z.number().int().positive(),dedupKey:z.string().regex(/^[a-f0-9]{64}$/).nullable(),deliveryId:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).max(200)
}).strict()),delivered:z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(2000)}).strict();
export function emptyState(){return {version:1,accounts:{},delivered:[]};}
export function duplicateKey(message) {
  const id=message.messageId?.trim();
  if(!id || !/^<[^<>\s]+@[^<>\s]+>$/.test(id)) return null;
  return createHash('sha256').update(JSON.stringify([id,message.date,message.size,message.from])).digest('hex');
}
export async function baselineAccount(state,account,mail,save,now=new Date().toISOString()) {
  stateSchema.parse(state);if(state.accounts[account]) return;
  const initial=await mail.baseline();
  const candidate=structuredClone(state);
  candidate.accounts[account]={mailbox:'INBOX',cursor:initial.cursor,baselineEstablishedAt:now,pending:[]};
  await save(stateSchema.parse(candidate));Object.assign(state,candidate);
}
// processMessage inspects body only in memory and returns notify:boolean; emits no content to disk.
// deliver resolves only after durable destination acknowledgement using deliveryId as idempotency key.
export async function catchupAccount(state,account,mail,{save,processMessage,deliver,maxPages=20}) {
  if(!Number.isInteger(maxPages)||maxPages<1||maxPages>20) throw new Error('PAGE_BUDGET_REJECTED');
  stateSchema.parse(state);const entry=state.accounts[account];
  if(!entry) throw new Error('BASELINE_REQUIRED');
  if(entry.pending.length) throw new Error('DELIVERY_RECONCILIATION_REQUIRED');
  let cursor={...entry.cursor};let hasMore=false;let processed=0;
  for(let pageNumber=0;pageNumber<maxPages;pageNumber++) {
    const page=await mail.page(cursor,{refreshSnapshot:pageNumber===0 && cursor.afterUid===cursor.upperUid});
    for(const message of page.messages) {
      const dedupKey=duplicateKey(message);
      const body=await mail.windowBody({uid:message.uid,uidValidity:page.uidValidity,window:page.window});
      const notify=await processMessage(body);
      if(typeof notify!=='boolean') throw new Error('CLASSIFICATION_REQUIRED');
      const candidate=structuredClone(state);const current=candidate.accounts[account];
      if(notify && (!dedupKey || !candidate.delivered.includes(dedupKey))) {
        const deliveryId=createHash('sha256').update(JSON.stringify([account,page.uidValidity,message.uid])).digest('hex');
        // Persist pending IDs before external delivery. Crash => require ack reconciliation, never blindly resend.
        current.cursor.upperUid=page.nextCursor.upperUid;
        current.pending=[{uid:message.uid,dedupKey,deliveryId}];
        await save(stateSchema.parse(candidate));Object.assign(state,structuredClone(candidate));
        const acknowledged=await deliver({deliveryId,account,body});
        if(acknowledged!==true) throw new Error('DELIVERY_RECONCILIATION_REQUIRED');
        current.pending=[];
        if(dedupKey) candidate.delivered=[...candidate.delivered,dedupKey].slice(-2000);
      }
      current.cursor={uidValidity:page.uidValidity,afterUid:message.uid,upperUid:page.nextCursor.upperUid};
      await save(stateSchema.parse(candidate));Object.assign(state,candidate);processed++;
    }
    const checkpoint=structuredClone(state);
    checkpoint.accounts[account].cursor=page.nextCursor;
    await save(stateSchema.parse(checkpoint));Object.assign(state,checkpoint);
    cursor=page.nextCursor;hasMore=page.hasMore;
    if(!hasMore) break;
  }
  return {processed,hasMore,cursor:state.accounts[account].cursor};
}
export async function reconcilePending(state,account,isDelivered,save) {
  stateSchema.parse(state);const candidate=structuredClone(state);const entry=candidate.accounts[account];
  if(!entry) throw new Error('BASELINE_REQUIRED');
  for(const pending of entry.pending) {
    const acknowledged=await isDelivered(pending.deliveryId);
    if(acknowledged!==true) throw new Error('DELIVERY_RECONCILIATION_REQUIRED');
    entry.cursor.afterUid=pending.uid;
    if(pending.dedupKey) candidate.delivered=[...candidate.delivered,pending.dedupKey].slice(-2000);
  }
  entry.pending=[];await save(stateSchema.parse(candidate));Object.assign(state,candidate);
}
