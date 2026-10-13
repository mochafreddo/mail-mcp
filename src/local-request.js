import { z } from 'zod';
import { schemas } from './mail.js';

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
