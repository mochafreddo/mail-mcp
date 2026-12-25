import { createHash } from 'node:crypto';
import { z } from 'zod';
import {readRuntimeConfig,configDigest} from './runtime-config.ts';
export const RUNTIME_CONFIG=readRuntimeConfig();
export const PUBLIC_ACCOUNT=RUNTIME_CONFIG.accountId;
export const START_BOUNDARY=Object.freeze(RUNTIME_CONFIG.startBoundary);
export const RECEIPT_START_MS=START_BOUNDARY.utc===null?-Infinity:Date.parse(START_BOUNDARY.utc);
export const CONFIG_DIGEST=configDigest(RUNTIME_CONFIG);
import type {ShortenedField} from './message-limits.ts';
import {cursorSchema} from './state-contract.ts';
export {uid,cursorSchema} from './state-contract.ts';
export function duplicateKey(message:{messageId?:string|null;date?:string|null;size?:number;from?:unknown[];shortened?:ShortenedField[]}) {
  if(message.shortened?.some(field=>field==='messageId'||field==='from')) return null;
  const id=message.messageId?.trim();
  if(!id || !/^<[^<>\s]+@[^<>\s]+>$/.test(id)) return null;
  return createHash('sha256').update(JSON.stringify([id,message.date,message.size,message.from])).digest('hex');
}

export type Cursor=z.infer<typeof cursorSchema>;
