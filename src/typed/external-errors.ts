import { z } from 'zod';

const uid=z.number().int().min(0).max(4294967295);
const uidNext=z.number().int().min(1).max(4294967296);
export const continuityEvidence=z.object({
 afterUid:uid.optional(),
 upperUid:uid.optional(),
 uidNext:uidNext.nullable(),
 uidValidityMatches:z.boolean().nullable(),
 responseUidNext:uidNext.nullable(),
 responseUidValidityMatches:z.boolean().nullable(),
 authCommandCount:z.number().int().min(0).max(1)
}).strict();
export type ContinuityEvidence=z.infer<typeof continuityEvidence>;

export class ContinuityError extends Error {
 readonly code:string;
 readonly continuity:ContinuityEvidence;
 constructor(code:string,continuity:ContinuityEvidence){
  super(code);
  this.code=code;
  this.continuity=continuity;
 }
}

// Errors are untrusted input. Only read the named public diagnostics we allow.
export function errorField(error:unknown,key:string):unknown{
 return error!==null&&typeof error==='object'&&key in error?Reflect.get(error,key):undefined;
}
