import { constants } from 'node:fs';
import { mkdir, open, rename, unlink, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
export type Save<S>=(value:S)=>Promise<void>;
export type Codec<S>={parse(value:unknown):S};
type StoreOptions<S>={schema:Codec<S>;initial:()=>S};
// Not invoked during setup. A lock spans the full read/process/checkpoint cycle, per task run.
export async function withStateStore<R,S>(action:(state:S,save:Save<S>)=>Promise<R>,file:string,{schema,initial}:StoreOptions<S>) : Promise<R> {
  const parent=path.dirname(file);await mkdir(parent,{recursive:true,mode:0o700});
  if((await lstat(parent)).isSymbolicLink()) throw new Error('STATE_PATH_REJECTED');
  const lock=file+'.lock';let owner;
  try {owner=await open(lock,'wx',0o600);} catch {throw new Error('STATE_LOCKED');}
  try {
    let state:S;
    try {const input=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try {
      const stat=await input.stat();if(!stat.isFile()||stat.size>1024*1024) throw new Error('STATE_REJECTED');
      state=schema.parse(JSON.parse(await input.readFile('utf8')));
    }finally {await input.close();}}
    catch(error){if(error && typeof error==='object' && 'code' in error && error.code==='ENOENT') state=initial();else throw error;}
    const save:Save<S>=async value=>{
      const encoded=JSON.stringify(schema.parse(value));const temp=file+'.'+randomUUID()+'.tmp';
      const output=await open(temp,'wx',0o600);
      try {
        try {await output.writeFile(encoded);await output.sync();}finally {await output.close();}
        await rename(temp,file);const directory=await open(parent,constants.O_RDONLY);try {await directory.sync();}finally {await directory.close();}
      }finally {await unlink(temp).catch(()=>{});}
    };
    return await action(state,save);
  }finally {await owner.close();await unlink(lock);}
}
