import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { LocalMail } from './local-mail.js';
import { schemas, MailError } from './mail.js';

const requestSchema=z.discriminatedUnion('op',[
  z.object({op:z.literal('brief')}).strict(),
  z.object({op:z.literal('list'),limit:z.number().int().min(1).max(5).default(3)}).strict(),
  z.object({op:z.literal('search'),limit:z.number().int().min(1).max(5).default(3),filters:schemas.search.shape.filters}).strict(),
  z.object({op:z.literal('fetch'),uid:schemas.fetch.shape.uid,uidValidity:schemas.fetch.shape.uidValidity}).strict()
]);
export async function executeLocal(request,mail) {
  const input=requestSchema.parse(request);
  if (input.op==='brief') return mail.brief();
  if (input.op==='list') return mail.latest(input.limit);
  if (input.op==='search') return mail.recentSearch(input.filters,input.limit);
  return mail.recentBody({uid:input.uid,uidValidity:input.uidValidity});
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    const mail=new LocalMail();
    if (process.argv.length!==3 || !['check','request'].includes(process.argv[2])) throw new MailError('LOCAL_INPUT_REJECTED');
    if (process.argv[2]==='check') result=await mail.check();
    else {
      const input=readFileSync(0); if(input.length>8192) throw new MailError('LOCAL_INPUT_REJECTED');
      result=await executeLocal(JSON.parse(input.toString('utf8')),mail);
    }
  } catch(error) {
    result={error:error instanceof MailError ? error.code : 'LOCAL_INPUT_REJECTED'};
    process.exitCode=1;
  }
  // Intentional one-shot response to the caller, not a file log. Check mode contains status only.
  process.stdout.write(JSON.stringify(result)+'\n');
}
