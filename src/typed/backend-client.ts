import {z} from 'zod';
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js';
import {ContinuityError,continuityEvidence,errorField} from './external-errors.ts';
import type {MailAdapter} from './mailbox-workflow.ts';
type CallResult=Awaited<ReturnType<Client['callTool']>>;
type Call=(request:unknown)=>Promise<CallResult>;
type Pipe={on(event:'data',listener:(chunk:Buffer|string)=>void):unknown};
type ClientTransport=Transport&{readonly stderr?:Pipe|null};
type TransportFactory=()=>ClientTransport;
const requestSchema=z.object({name:z.enum(['mail_list','mail_search','mail_fetch']),arguments:z.record(z.string(),z.unknown())}).passthrough();
function checked(raw:unknown){
 if(errorField(errorField(raw,'arguments'),'account')!==PUBLIC_ACCOUNT)throw Error('ACCOUNT_REJECTED');
 if(!['mail_list','mail_search','mail_fetch'].includes(String(errorField(raw,'name'))))throw Error('MCP_INPUT_REJECTED');
 const r=requestSchema.parse(raw);
 const method=r.name==='mail_list'?'list':r.name==='mail_search'?'search':'fetch';
 const args=catchupSchemas[method].parse(r.arguments);
 if('baseline' in args&&args.baseline)throw Error('EXPLICIT_START_REQUIRED');
 return {name:r.name,args};
}
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { backendSchemas as catchupSchemas,backendOutputs } from '../backend-protocol.js';
import { PUBLIC_ACCOUNT,RUNTIME_CONFIG,CONFIG_DIGEST } from '../mail-protocol.js';
export const BACKEND_BRIDGE=RUNTIME_CONFIG.installRoot+'/MailMcpBridge';
async function withMailClient<T>(action:(call:Call)=>Promise<T>,transportFactory?:TransportFactory):Promise<T>{
  if(!transportFactory&&(!BACKEND_BRIDGE.startsWith('/')||/[\x00-\x1f\x7f]/.test(BACKEND_BRIDGE)))throw Error('MCP_UNAVAILABLE');
  const transport:ClientTransport=transportFactory?transportFactory():new StdioClientTransport({command:BACKEND_BRIDGE,args:[PUBLIC_ACCOUNT],env:{PATH:'/usr/bin:/bin'},stderr:'pipe'});
  // Native raw diagnostics never forwarded; only exact safe classifications retained.
  let failure:string|undefined;let buffer='';
  transport.stderr?.on('data',(chunk:Buffer|string)=>{buffer+=String(chunk);if(buffer.length>4096){buffer='';return;}
    let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
      if(['INTEGRITY_REJECTED','INSTALLATION_NOT_APPROVED','KEYCHAIN_LOCKED'].includes(line))failure=line;
      try{const v:unknown=JSON.parse(line);const code=errorField(v,'error');if(typeof code==='string'&&['KEYCHAIN_LOCKED','KEYCHAIN_AUTH_FAILED','KEYCHAIN_USER_INTERACTION_REQUIRED','KEYCHAIN_ITEM_NOT_FOUND','KEYCHAIN_UNAVAILABLE'].includes(code))failure=code;}catch{}
    }});
  const client=new Client({name:'mailbox-only-client',version:'0.6.0'});
  let opening:Promise<CallResult>|undefined;
  const ensure=()=>opening??=(async()=>{
    try{await client.connect(transport,{timeout:10000});}catch{throw Error(failure||'MCP_UNAVAILABLE');}
    const listed=await client.listTools();
    if(JSON.stringify(listed.tools.map(t=>t.name).sort())!==JSON.stringify(['mail_fetch','mail_list','mail_search']))throw Error('MCP_UNAVAILABLE');
    const inspection=await client.callTool({name:'mail_list',arguments:{account:PUBLIC_ACCOUNT,inspect:true}},undefined,{timeout:35000});
    if(inspection.isError){
      const error=refusal(inspection,true);
      if(error.message==='UIDVALIDITY_RESET_REQUIRED'||error.message==='AUTH_FAILED'||error.message==='IMAP_UNAVAILABLE'||error.message==='TIMEOUT')throw error;
      throw Error('MCP_CONFIG_MISMATCH');
    }
    if(errorField(inspection.structuredContent,'configDigest')!==CONFIG_DIGEST)throw Error('MCP_CONFIG_MISMATCH');
    return inspection;
  })();
  try{
    return await action(async (request:unknown)=>{
      const {name,args}=checked(request);
      // Workflow holds the state lock before this lazy first network access.
      if(!opening&&'inspect' in args&&args.inspect)return ensure();
      await ensure();
      const result=await client.callTool({name,arguments:args},undefined,{timeout:35000});
      if(!result.isError&&errorField(result.structuredContent,'configDigest')!==CONFIG_DIGEST)throw Error('MCP_CONFIG_MISMATCH');
      return result;
    });
  }finally{await client.close();}
}
export async function withCatchupAdapter<T>(action:(mail:MailAdapter)=>Promise<T>,transportFactory?:TransportFactory):Promise<T>{
  return withMailClient(async call=>{
    const invoke=async(name:'mail_list'|'mail_fetch',args:object)=>{
      const result=await call({name,arguments:{account:PUBLIC_ACCOUNT,...args}});
      if(result.isError)throw refusal(result);
      return result.structuredContent;
    };
    return action({
      inspect:async()=>{
        const output=backendOutputs.list.safeParse(await invoke('mail_list',{inspect:true}));
        if(!output.success||!('uidNext' in output.data))throw Error('OUTPUT_REJECTED');
        return output.data;
      },
      page:async(cursor,options)=>{
        const output=backendOutputs.list.safeParse(await invoke('mail_list',{cursor,refreshSnapshot:options.refreshSnapshot}));
        if(!output.success||!('messages' in output.data))throw Error('OUTPUT_REJECTED');
        return output.data;
      },
      windowBody:async input=>{
        const output=backendOutputs.fetch.safeParse(await invoke('mail_fetch',input));
        if(!output.success)throw Error('OUTPUT_REJECTED');
        return output.data;
      }
    });
  },transportFactory);
}
function refusal(result:CallResult,verifyConfig=false):Error{
  const first=Array.isArray(result.content)?result.content[0]:undefined;
  try{
    const value:unknown=JSON.parse(String(errorField(first,'text')));
    if(verifyConfig&&errorField(value,'configDigest')!==CONFIG_DIGEST)return Error('MCP_CONFIG_MISMATCH');
    const code=errorField(value,'error');
    if(typeof code==='string'){
      if(['UIDVALIDITY_RESET_REQUIRED','CURSOR_REJECTED','IMAP_UNAVAILABLE'].includes(code)){
        const parsed=continuityEvidence.safeParse(errorField(value,'continuity'));
        if(parsed.success)return new ContinuityError(code,parsed.data);
      }
      return Error(code);
    }
  }catch{}
  return Error('MCP_UNAVAILABLE');
}
