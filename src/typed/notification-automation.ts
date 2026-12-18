import {z} from 'zod';
import {PUBLIC_ACCOUNT as account} from './mail-protocol.ts';
import {withCatchupAdapter} from './backend-client.ts';
import {workflow,type MailAdapter,type MailBody} from './mailbox-workflow.ts';

const schedule=z.object({
  intervalMinutes:z.number().int().positive(),
  destination:z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/).refine(s=>s.trim()===s)
}).strict();
const request=z.discriminatedUnion('action',[
  schedule.extend({action:z.literal('enable')}),
  z.object({action:z.literal('disable')}).strict(),
  z.object({action:z.literal('tick')}).strict()
]);
type Schedule=z.infer<typeof schedule>;
export type NotificationParent={
  scheduler?:{
    verify(account:string,choice:Schedule):Promise<boolean>;
    replace(account:string,choice:Schedule|null):Promise<void>;
    read(account:string):Promise<unknown>;
  };
  receiver?:{
    verify(destination:string):Promise<boolean>;
    send(message:{destination:string;deliveryId:string;body:MailBody}):Promise<void>;
    lookup(destination:string,deliveryId:string):Promise<unknown>;
  };
};

export async function notifications(raw:unknown,{scheduler,receiver}:NotificationParent,
  {file,mail,markRetained}:{file?:string;mail?:MailAdapter;markRetained?:()=>Promise<void>}={}){
  const input=request.parse(raw);
  const unavailable={status:'AUTOMATION_UNAVAILABLE'};
  if(!scheduler?.read||!scheduler.replace)return unavailable;
  const disable=async()=>{
    await scheduler.replace(account,null);
    if(await scheduler.read(account)!==null)throw Error('SCHEDULE_CHANGE_UNCONFIRMED');
    return {status:'DISABLED'};
  };
  if(input.action==='disable')return disable();
  const choice=input.action==='enable'
    ?{intervalMinutes:input.intervalMinutes,destination:input.destination}
    :schedule.nullable().parse(await scheduler.read(account));
  if(!choice)return {status:'DISABLED'};
  const {destination}=choice;
  if(!scheduler.verify||!receiver?.send||!receiver.lookup||!receiver.verify||
    await scheduler.verify(account,choice)!==true||await receiver.verify(destination)!==true)return unavailable;

  const action=input.action==='enable'?'activate':'next';
  const read=(adapter:MailAdapter)=>workflow({action},{file,mail:adapter,firstActivation:!!markRetained});
  let result;
  try{
    result=mail?await read(mail):await withCatchupAdapter(read);
  }catch(error){
    if(error instanceof Error&&['CURSOR_REJECTED','UIDVALIDITY_RESET_REQUIRED','MIGRATION_REQUIRED'].includes(error.message))await disable();
    throw error;
  }
  if(input.action==='enable'){
    await markRetained?.();
    if(result.status!=='ACTIVATED'&&result.status!=='RESUMED')return {status:result.status};
    try{
      await scheduler.replace(account,choice);
      const saved=schedule.parse(await scheduler.read(account));
      if(saved.destination!==destination||saved.intervalMinutes!==choice.intervalMinutes)throw Error('SCHEDULE_MISMATCH');
    }catch{
      await disable();
      throw Error('SCHEDULE_CHANGE_UNCONFIRMED');
    }
    return {status:'ENABLED'};
  }
  if(!result.body)return {status:result.status};
  const {deliveryId,body}=result;
  const reservation=await workflow({action:'reserve',deliveryId},{file});
  if(reservation.status!=='SEND_RESERVED')return {status:reservation.status};
  const uncertain={status:'DELIVERY_RECONCILIATION_REQUIRED',deliveryId};
  let evidence;
  try{
    await receiver.send({destination,deliveryId,body});
    evidence=await receiver.lookup(destination,deliveryId);
  }catch{
    return uncertain;
  }
  const receipt=z.object({
    destination:z.literal(destination),deliveryId:z.literal(deliveryId),
    acceptanceRef:z.string().max(256).refine(s=>s.trim().length>0)
  }).safeParse(evidence);
  if(!receipt.success)return uncertain;
  return workflow({action:'accepted',deliveryId,acceptanceRef:receipt.data.acceptanceRef},{file});
}
