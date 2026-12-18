import path from 'node:path';
import {z} from 'zod';
import {bindNativeConfig,configDigest,type RuntimeConfig} from './runtime-config.ts';
import type {NotificationParent} from './notification-automation.ts';

type Profile={
  home:string;platform:string;root:string;identity:string;uidValidity:string;
  startBoundary:RuntimeConfig['startBoundary'];
};
type Context=Omit<Profile,'home'|'platform'>&{
  options:Pick<Profile,'home'|'platform'>;
  release:{version:string;platform:string;arch:string;entry:string;files:Record<string,string>};
  retained:boolean;
  markRetained:()=>Promise<void>;
};

export function employeeRuntime({home,platform,root,identity,uidValidity,startBoundary}:Profile):RuntimeConfig{
  const data=path.join(home,platform==='win32'?'AppData/Local':'Library/Application Support','MailMCP');
  return {
    version:1,accountId:'primary',username:z.string().regex(/^[a-f0-9]{64}$/).parse(identity),
    host:'ezmail.bizmeka.com',mailbox:'INBOX',installRoot:root,
    keychainPath:path.join(home,'Library/Keychains/login.keychain-db'),keychainService:'MailMCP',itemLabel:'MailMCP',
    statePath:path.join(data,'state',identity+'.json'),expectedUidValidity:uidValidity,statePolicy:'resume-only',startBoundary
  };
}

let bound=false;
export async function employeeNotifications(raw:unknown,parent:NotificationParent,context:Context){
  const {root,release,options,retained,markRetained}=context;
  const {verifyRelease}=await import('../installation.js');
  const launcher=verifyRelease(root,release,options);
  const config=employeeRuntime({...context,...options});
  if(!bound){
    bindNativeConfig(config);
    bound=true;
  }
  const {CONFIG_DIGEST}=await import('./mail-protocol.ts');
  if(configDigest(config)!==CONFIG_DIGEST)throw Error('MCP_CONFIG_MISMATCH');
  const {workflow,workflowRequest}=await import('./mailbox-workflow.ts');
  const local=workflowRequest.safeParse(raw);
  if(local.success){
    if(!['status','accepted','not-sent'].includes(local.data.action))throw Error('INPUT_REJECTED');
    return workflow(local.data);
  }
  const {notifications}=await import('./notification-automation.ts');
  const {withCatchupAdapter}=await import('./backend-client.ts');
  return withCatchupAdapter(mail=>notifications(raw,parent,{
    mail,markRetained:retained===false?markRetained:undefined
  }),launcher);
}
