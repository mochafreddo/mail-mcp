// Public, fixed wire contract. No credential, process, workflow or IMAP imports.
import { z } from 'zod';
import {continuityEvidence} from './external-errors.ts';
import { PUBLIC_ACCOUNT,START_BOUNDARY,CONFIG_DIGEST,RUNTIME_CONFIG,cursorSchema } from '../mail-protocol.js';
import {MESSAGE_LIMITS as limits,SHORTENABLE_FIELDS} from './message-limits.ts';
import { PAGE_UID_SPAN,isBoundedUidWindow,uidInWindow } from './state-contract.ts';
const account=z.literal(PUBLIC_ACCOUNT);
const boundCursor=cursorSchema.refine(c=>c.uidValidity===RUNTIME_CONFIG.expectedUidValidity,'UIDVALIDITY mismatch');
const window=boundCursor.refine(isBoundedUidWindow,'Window too wide');
const searchCursor=boundCursor.safeExtend({bounded:z.literal(true).optional(),incomplete:z.literal(true).optional()});
const clean=z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const filters=z.object({
 subject:clean.optional(),from:clean.optional(),unread:z.boolean().optional(),body:clean.optional(),
 since:z.iso.date().optional(),before:z.iso.date().optional()
}).strict().refine(f=>Object.keys(f).length>0,'At least one filter is required')
 .refine(f=>!f.since||!f.before||f.since<f.before,'since must precede before');
export const backendSchemas={
 list:z.object({account,inspect:z.boolean().optional(),cursor:boundCursor.optional(),refreshSnapshot:z.boolean().optional()}).strict().refine(i=>i.inspect===true?!i.cursor&&!i.refreshSnapshot:!!i.cursor,'Explicit cursor or inspect required'),
 search:z.object({
  account,window:searchCursor.refine(isBoundedUidWindow,'Window too wide').optional(),cursor:searchCursor.optional(),
  limit:z.number().int().min(1).max(5).default(5),filters
 }).strict().refine(i=>!!i.window!==!!i.cursor,'Supply either window or cursor'),
 fetch:z.object({account,uid:z.number().int().min(1).max(4294967295),uidValidity:z.literal(RUNTIME_CONFIG.expectedUidValidity),window,snapshotUpperUid:cursorSchema.shape.upperUid.optional()}).strict().refine(i=>i.uidValidity===i.window.uidValidity&&uidInWindow(i.uid,i.window)&&(i.snapshotUpperUid??i.window.upperUid)>=i.window.upperUid,'UID outside window or window outside snapshot')
};
const address=z.object({name:z.string().max(limits.addressName),address:z.string().max(limits.address)}).strict();
const message=z.object({uid:z.number().int().positive(),messageId:z.string().max(limits.messageId).nullable(),subject:z.string().max(limits.subject),from:z.array(address).max(limits.addresses),to:z.array(address).max(limits.addresses),date:z.string().nullable(),size:z.number().nonnegative(),read:z.boolean(),receivedAt:z.string().datetime(),shortened:z.array(z.enum(SHORTENABLE_FIELDS)).min(1).optional()}).strict();
const base={configDigest:z.literal(CONFIG_DIGEST),account,mailbox:z.literal('INBOX'),uidValidity:z.literal(RUNTIME_CONFIG.expectedUidValidity)};
const page=z.object({...base,messages:z.array(message).max(PAGE_UID_SPAN),window,nextCursor:boundCursor,hasMore:z.boolean()}).strict();
const inspect=z.object({...base,continuity:continuityEvidence.optional(),uidNext:z.number().int().min(1).max(4294967296),startBoundary:z.object({date:z.literal(START_BOUNDARY.date),timeZone:z.literal(START_BOUNDARY.timeZone),utc:z.literal(START_BOUNDARY.utc)}).strict()}).strict();
const bodyBase=message.omit({receivedAt:true}).extend({
 ...base,
 attachments:z.array(z.object({filename:z.string().max(limits.filename),contentType:z.string().max(limits.contentType),size:z.number().nonnegative()}).strict()).max(limits.attachments),
 readStatePreserved:z.literal(true),
 contentTrust:z.string().max(256)
});
const body=z.union([
 bodyBase.extend({text:z.string().max(10000),bodyBytes:z.number().int().min(0).max(65536),bodyMayBeTruncated:z.boolean()}),
 bodyBase.extend({text:z.null(),bodyUnavailable:z.literal('NO_TEXT_BODY'),bodyBytes:z.literal(0),bodyMayBeTruncated:z.literal(false)})
]);
const search=page.extend({messages:z.array(message).max(5),nextCursor:searchCursor,coverage:z.enum(['more','exhausted','window-complete','incomplete'])});
export const backendOutputs={list:z.union([inspect,page]),search,fetch:body};
