import {readRuntimeConfig} from './runtime-config.ts';
import type {ImapFlow,ImapFlowOptions,MailboxObject,FetchMessageObject,MessageAddressObject} from 'imapflow';
export type MailConfig={host:string;user:string;pass:string};
export type ReadClient=Omit<ImapFlow,'mailbox'>&{mailbox:MailboxObject};
import { z } from 'zod';

export class MailError extends Error {
  code:string;
  constructor(code:string) { super(code); this.code = code; }
}
const clean = z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const base = { mailbox: clean.default('INBOX') };
const page = { limit: z.number().int().min(1).max(50).default(20), beforeUid: z.number().int().min(1).max(4294967295).optional() };
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s);
export const schemas = {
  search: z.object({ ...base, ...page, filters: z.object({
    from: clean.optional(), subject: clean.optional(), text: z.string().min(1).max(500).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
    since: date.optional(), before: date.optional(), unread: z.boolean().optional()
  }).strict().refine(f => Object.keys(f).length > 0, 'At least one filter is required') }).strict(),
  fetch: z.object({ ...base, uid: z.number().int().min(1).max(4294967295), uidValidity: z.string().regex(/^[1-9][0-9]{0,19}$/) }).strict()
};

export function readConfig(env:NodeJS.ProcessEnv = process.env):MailConfig {
  let config:ReturnType<typeof readRuntimeConfig>;
  try{config=readRuntimeConfig(env);}catch(e){throw new MailError(e instanceof Error&&e.message==='CONFIG_REQUIRED'?'CONFIG_REQUIRED':'CONFIG_REJECTED');}
  const pass=env.MAIL_MCP_PASSWORD;
  if(env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||env.MAIL_MCP_HOST||env.MAIL_MCP_USER||env.MAIL_MCP_PORT||(env.MAIL_MCP_ACCOUNT&&env.MAIL_MCP_ACCOUNT!==config.accountId))throw new MailError('CONFIG_REJECTED');
  if(!pass||pass.length>4096)throw new MailError('CONFIG_REQUIRED');
  return {host:config.host,user:config.username,pass};
}

export function imapOptions(config:MailConfig):ImapFlowOptions {
  return { host: config.host, port: 993, secure: true, auth: { user: config.user, pass: config.pass, ...(config.host.toLowerCase()==='ezmail.bizmeka.com'?{loginMethod:'LOGIN' as const}:{}) },
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }, logger: false, logRaw: false,
    disableAutoIdle: true, disableCompression: true, connectionTimeout: 10000, greetingTimeout: 10000,
    socketTimeout: 15000 };
}

export function summary(message:Pick<FetchMessageObject,'uid'>&Partial<FetchMessageObject>) {
  const e = message.envelope || {};
  const addresses = (list:MessageAddressObject[]|undefined) => (list || []).map(a => ({ name: a.name || '', address: a.address || '' }));
  return { uid: message.uid, messageId: e.messageId || null, subject: e.subject || '', from: addresses(e.from), to: addresses(e.to),
    date: e.date instanceof Date ? e.date.toISOString() : null, size: message.size || 0, read: message.flags?.has('\\Seen') || false };
}
