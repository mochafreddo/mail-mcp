import { constants } from 'node:fs';
import { mkdir, open, rename, unlink, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { emptyState, stateSchema } from './catchup-state.js';
export const STATE_PATH=path.resolve('.mail-mcp-state/hourly.json');
// Not invoked during setup. A lock spans the full read/process/checkpoint cycle, per task run.
export async function withStateStore(action,file=STATE_PATH) {
  const parent=path.dirname(file);await mkdir(parent,{recursive:true,mode:0o700});
  if((await lstat(parent)).isSymbolicLink()) throw new Error('STATE_PATH_REJECTED');
  const lock=file+'.lock';let owner;
  try {owner=await open(lock,'wx',0o600);} catch {throw new Error('STATE_LOCKED');}
  try {
    let state;
    try {const input=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try {
      const stat=await input.stat();if(!stat.isFile()||stat.size>1024*1024) throw new Error('STATE_REJECTED');
      state=stateSchema.parse(JSON.parse(await input.readFile('utf8')));
    }finally {await input.close();}}
    catch(error){if(error.code==='ENOENT') state=emptyState();else throw error;}
    const save=async value=>{
      const encoded=JSON.stringify(stateSchema.parse(value));const temp=file+'.'+randomUUID()+'.tmp';
      const output=await open(temp,'wx',0o600);
      try {await output.writeFile(encoded);await output.sync();}finally {await output.close();}
      try {await rename(temp,file);const directory=await open(parent,constants.O_RDONLY);try {await directory.sync();}finally {await directory.close();}}
      finally {await unlink(temp).catch(()=>{});}
    };
    return await action(state,save);
  }finally {await owner.close();await unlink(lock);}
}
