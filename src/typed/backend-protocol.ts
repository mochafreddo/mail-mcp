// Public, fixed wire contract. No credential, process, workflow or IMAP imports.
import { z } from 'zod';
import { PUBLIC_ACCOUNT,START_BOUNDARY,CONFIG_DIGEST,RUNTIME_CONFIG,cursorSchema } from '../mail-protocol.js';
import { PAGE_UID_SPAN,isBoundedUidWindow,uidInWindow } from './state-contract.ts';
const account=z.literal(PUBLIC_ACCOUNT);
const boundCursor=cursorSchema.refine(c=>c.uidValidity===RUNTIME_CONFIG.expectedUidValidity,'UIDVALIDITY mismatch');
const window=boundCursor.refine(isBoundedUidWindow,'Window too wide');
const clean=z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
export const backendSchemas={
 list:z.object({account,inspect:z.boolean().optional(),cursor:boundCursor.optional(),refreshSnapshot:z.boolean().optional()}).strict().refine(i=>i.inspect===true?!i.cursor&&!i.refreshSnapshot:!!i.cursor,'Explicit cursor or inspect required'),
 search:z.object({account,window,limit:z.number().int().min(1).max(5).default(5),filters:z.object({subject:clean.optional(),from:clean.optional(),unread:z.boolean().optional()}).strict().refine(f=>Object.keys(f).length>0)}).strict(),
 fetch:z.object({account,uid:z.number().int().min(1).max(4294967295),uidValidity:z.literal(RUNTIME_CONFIG.expectedUidValidity),window,snapshotUpperUid:cursorSchema.shape.upperUid.optional()}).strict().refine(i=>i.uidValidity===i.window.uidValidity&&uidInWindow(i.uid,i.window)&&(i.snapshotUpperUid??i.window.upperUid)>=i.window.upperUid,'UID outside window or window outside snapshot')
};
const address=z.object({name:z.string().max(256),address:z.string().max(320)}).strict();
const message=z.object({uid:z.number().int().positive(),messageId:z.string().max(512).nullable(),subject:z.string().max(1024),from:z.array(address).max(20),to:z.array(address).max(20),date:z.string().nullable(),size:z.number().nonnegative(),read:z.boolean(),receivedAt:z.string().datetime()}).strict();
const base={configDigest:z.literal(CONFIG_DIGEST),account,mailbox:z.literal('INBOX'),uidValidity:z.literal(RUNTIME_CONFIG.expectedUidValidity)};
const page=z.object({...base,messages:z.array(message).max(PAGE_UID_SPAN),window,nextCursor:boundCursor,hasMore:z.boolean()}).strict();
const inspect=z.object({...base,uidNext:z.number().int().min(1).max(4294967296),startBoundary:z.object({date:z.literal(START_BOUNDARY.date),timeZone:z.literal(START_BOUNDARY.timeZone),utc:z.literal(START_BOUNDARY.utc)}).strict()}).strict();
const bodyBase=message.omit({receivedAt:true}).extend({
 ...base,
 attachments:z.array(z.object({filename:z.string().max(512),contentType:z.string().max(128),size:z.number().nonnegative()}).strict()).max(50),
 readStatePreserved:z.literal(true),
 contentTrust:z.string().max(256)
});
const body=z.union([
 bodyBase.extend({text:z.string().max(10000),bodyBytes:z.number().int().min(0).max(65536),bodyMayBeTruncated:z.boolean()}),
 bodyBase.extend({text:z.null(),bodyUnavailable:z.literal('NO_TEXT_BODY'),bodyBytes:z.literal(0),bodyMayBeTruncated:z.literal(false)})
]);
export const backendOutputs={list:z.union([inspect,page]),search:page,fetch:body};
