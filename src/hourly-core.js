import { callMailTool } from './catchup-client.js';
import { MailError } from './mail.js';
import { baselineAccount,catchupAccount,reconcilePending } from './catchup-state.js';
import { withStateStore } from './state-store.js';
export function mcpMailbox(account,call=callMailTool) {
  const invoke=async(name,arguments_)=>{
    const result=await call({name,arguments:{account,...arguments_}});
    if(result.isError) throw new MailError(JSON.parse(result.content[0].text).error);
    return result.structuredContent;
  };
  return {baseline:()=>invoke('mail_list',{baseline:true}),
    page:(cursor,options)=>invoke('mail_list',{cursor,refreshSnapshot:options.refreshSnapshot}),
    windowBody:input=>invoke('mail_fetch',input)};
}
// Parent supplies importance classification and acknowledged delivery to the original conversation.
// No background scheduler, implicit send, local body log or automatic auth retry.
export async function runHourly(account,{processMessage,deliver,checkDelivery,maxPages=20,store=withStateStore,call=callMailTool}) {
  if(typeof processMessage!=='function'||typeof deliver!=='function') throw new Error('DELIVERY_ADAPTER_REQUIRED');
  return store(async(state,save)=>{
    const mail=mcpMailbox(account,call);
    if(!state.accounts[account]) {await baselineAccount(state,account,mail,save);return {account,status:'BASELINE_ESTABLISHED',historicalMessagesNotified:0};}
    if(state.accounts[account].pending.length && typeof checkDelivery==='function') await reconcilePending(state,account,checkDelivery,save);
    return {account,status:'CATCHUP_OK',...await catchupAccount(state,account,mail,{save,processMessage,deliver,maxPages})};
  });
}
