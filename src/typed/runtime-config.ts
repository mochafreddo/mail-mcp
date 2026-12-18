import {constants,openSync,closeSync,fstatSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
const text=z.string().min(1).max(256).regex(/^[^\x00-\x20\x7f]+$/);
const absolute=z.string().max(4096).refine(p=>path.isAbsolute(p)&&path.normalize(p)===p&&!/[\x00-\x1f\x7f]/.test(p));
const datedBoundary=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),timeZone:text,utc:z.string().datetime()}).strict().superRefine((b,c)=>{
 try{
  const d=new Date(b.utc);if(d.toISOString()!==b.utc||d.getUTCMilliseconds()!==0)throw Error();
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:b.timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(d).map(p=>[p.type,p.value]));
  if(`${parts.year}-${parts.month}-${parts.day}`!==b.date||parts.hour!=='00'||parts.minute!=='00'||parts.second!=='00')throw Error();
 }catch{c.addIssue({code:'custom',message:'Boundary must be exact local midnight in the named timezone'});}
});
export const boundarySchema=z.union([
 datedBoundary,
 z.object({date:z.null(),timeZone:z.literal('UTC'),utc:z.null()}).strict()
]);
export const runtimeConfigSchema=z.object({version:z.literal(1),accountId:text,username:text,host:z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/),mailbox:z.literal('INBOX'),installRoot:absolute,keychainPath:absolute,keychainService:text,itemLabel:z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/),statePath:absolute,expectedUidValidity:z.string().regex(/^[1-9][0-9]{0,19}$/),statePolicy:z.enum(['resume-only','initialize-empty']),startBoundary:boundarySchema}).strict().superRefine((v,c)=>{
 if(v.statePath===v.installRoot||v.statePath.startsWith(v.installRoot+'/'))c.addIssue({code:'custom',message:'Mutable state must be outside the backend'});
});
export type RuntimeConfig=z.infer<typeof runtimeConfigSchema>;
export function validateRuntimeConfig(raw:unknown):RuntimeConfig{try{return runtimeConfigSchema.parse(raw);}catch{throw Error('CONFIG_REJECTED');}}
let nativeConfig:RuntimeConfig|undefined;
export function bindNativeConfig(raw:unknown){
 if(nativeConfig||process.env.MAIL_MCP_CONFIG)throw Error('CONFIG_REJECTED');
 nativeConfig=Object.freeze(validateRuntimeConfig(raw));
}
export function readRuntimeConfig(env:NodeJS.ProcessEnv=process.env):RuntimeConfig{
 if(nativeConfig)return nativeConfig;
 const filename=env.MAIL_MCP_CONFIG;if(!filename)throw Error('CONFIG_REQUIRED');
 if(!absolute.safeParse(filename).success)throw Error('CONFIG_REJECTED');
 let fd:number|undefined;
 try{fd=openSync(filename,constants.O_RDONLY|constants.O_NOFOLLOW);const s=fstatSync(fd);if(!s.isFile()||s.size>16384||(s.mode&0o022)!==0||(process.getuid&&s.uid!==process.getuid()))throw Error();return validateRuntimeConfig(JSON.parse(readFileSync(fd,'utf8')));}
 catch{throw Error('CONFIG_REJECTED');}finally{if(fd!==undefined)closeSync(fd);}
}
export const configDigest=(c:RuntimeConfig)=>createHash('sha256').update(JSON.stringify(runtimeConfigSchema.parse(c))).digest('hex');
