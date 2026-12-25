import {closeSync,fsyncSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import {MailError} from './mail.js';
import {boundarySchema} from './typed/runtime-config.ts';

export const clientId=z.enum(['codex','claude-code','claude-desktop','cursor']);
export const address=z.email().max(254);
const staged=file=>file+'.new';
const receipt=z.strictObject({
  username:address,
  uidValidity:z.string().regex(/^[1-9][0-9]{0,19}$/),
  startBoundary:boundarySchema,
  savePassword:z.boolean(),
  registrations:z.partialRecord(clientId,z.strictObject({
    id:z.uuid(),
    server:z.strictObject({command:z.string().refine(isAbsolute),args:z.array(z.string())})
  }))
});

export function readReceipt(file) {
  try {
    return receipt.parse(JSON.parse(readFileSync(file,'utf8')));
  } catch (error) {
    if (error.code==='ENOENT') return null;
    throw new MailError('RECEIPT_REJECTED');
  }
}

export function writeReceipt(file,value) {
  const next=staged(file);
  const descriptor=openSync(next,'w',0o600);
  try {
    writeFileSync(descriptor,JSON.stringify(receipt.parse(value),null,2)+'\n');
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(next,file);
}

export function deleteReceipt(file) {
  for (const path of [staged(file),file]) rmSync(path,{force:true});
}
