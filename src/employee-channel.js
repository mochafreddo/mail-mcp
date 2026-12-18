import {fstatSync, writeFileSync} from 'node:fs';
import {createConnection, Socket} from 'node:net';
import {z} from 'zod';
import {boundarySchema} from './typed/runtime-config.ts';

const username = z.email().max(254);
export const profileSchema = z.strictObject({
  username,
  uidValidity:z.string().regex(/^[1-9][0-9]{0,19}$/),
  startBoundary:boundarySchema
});
const envelope = z.strictObject({
  username,
  password:z.string().min(1).max(4096).regex(/^[^\0\r\n]+$/),
  profile:profileSchema.nullable()
});

export async function readEnvelope(input) {
  const chunks = [];
  let size = 0;
  try {
    for await (const bytes of input.iterator({destroyOnReturn:false})) {
      size += bytes.length;
      if (size > 16384) break;
      chunks.push(bytes);
      const end = bytes.indexOf(10);
      if (end === -1) continue;
      if (end !== bytes.length-1) break;
      const text = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
      const value = envelope.parse(JSON.parse(text));
      if (value.profile && value.profile.username !== value.username) break;
      return value;
    }
    throw Error();
  } catch {
    throw Error('CREDENTIAL_REJECTED');
  }
}

export async function withNativeChannel(operation) {
  const windows = process.platform === 'win32';
  if (!windows) {
    const source=fstatSync(3);
    if (!source.isFIFO() && !source.isSocket()) throw Error('CREDENTIAL_REJECTED');
  }
  const input = windows ? createConnection(process.env.MAIL_MCP_PIPE) : new Socket({fd:3,readable:true,writable:false});
  const timeout = setTimeout(()=>input.destroy(), 10000);
  try {
    const credentials = await readEnvelope(input);
    clearTimeout(timeout);
    const profile = await operation(credentials);
    if (profile) {
      const line = JSON.stringify(profileSchema.parse(profile))+'\n';
      if (windows) await new Promise((resolve,reject)=>input.end(line, error=>error?reject(error):resolve()));
      else writeFileSync(4,line);
    }
  } finally {
    clearTimeout(timeout);
    input.destroy();
  }
}
