import { createHash } from 'node:crypto';
import { z } from 'zod';
export const PUBLIC_ACCOUNT='primary';
const start=process.env.MAIL_MCP_START_UTC || '2026-01-01T00:00:00.000Z';
if(!/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(start)||!Number.isFinite(Date.parse(start))||new Date(start).toISOString()!==start||(process.env.MAIL_MCP_TIME_ZONE&&process.env.MAIL_MCP_TIME_ZONE!=='Etc/UTC'))throw Error('CONFIG_REJECTED');
export const START_BOUNDARY=Object.freeze({date:start.slice(0,10),timeZone:'Etc/UTC',utc:start});
export const uid=z.number().int().min(0).max(4294967295);
export const cursorSchema=z.object({uidValidity:z.string().regex(/^[1-9][0-9]{0,19}$/),afterUid:uid,upperUid:uid}).strict().refine(c=>c.afterUid<=c.upperUid,'Invalid cursor bounds');
export function duplicateKey(message:{messageId?:string|null;date?:string|null;size?:number;from?:unknown[]}) {
  const id=message.messageId?.trim();
  if(!id || !/^<[^<>\s]+@[^<>\s]+>$/.test(id)) return null;
  return createHash('sha256').update(JSON.stringify([id,message.date,message.size,message.from])).digest('hex');
}

export type Cursor=z.infer<typeof cursorSchema>;
