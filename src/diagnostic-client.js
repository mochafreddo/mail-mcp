import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {PUBLIC_ACCOUNT} from './mail-protocol.js';
// No implicit helper/credential path: future live transport requires separate release approval.
export async function verifyDiagnostic(account,transportFactory) {
  if(account!==PUBLIC_ACCOUNT) throw new Error('ACCOUNT_REJECTED');
  if(typeof transportFactory!=='function')throw Error('DIAGNOSTIC_TRANSPORT_REQUIRED');
  const transport=transportFactory();
  const client=new Client({name:'dot-mail-diagnostic',version:'0.6.0'});let keychain,startupError;
  let buffer='';transport.stderr?.on('data',chunk=>{
    buffer+=String(chunk);if(buffer.length>2048){buffer='';return;}
    let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
      if(['AUTH_ATTEMPT_ALREADY_RESERVED','INTEGRITY_REJECTED','INSTALLATION_NOT_APPROVED'].includes(line))startupError=line;
      try {const value=JSON.parse(line);if(['KEYCHAIN_OK','KEYCHAIN_AUTH_FAILED','KEYCHAIN_USER_INTERACTION_REQUIRED','KEYCHAIN_ITEM_NOT_FOUND','KEYCHAIN_UNAVAILABLE','KEYCHAIN_LOCKED'].includes(value.error)&&Number.isInteger(value.osStatus)&&['READ_APPROVED_ITEM','OPEN_LOGIN','DISABLE_UI','LOCK_STATUS'].includes(value.stage)) keychain={error:value.error,osStatus:value.osStatus,stage:value.stage};}catch{}
    }
  });
  try {
    await client.connect(transport,{timeout:10000});
    const list=await client.listTools();
    if(JSON.stringify(list.tools.map(t=>t.name).sort())!==JSON.stringify(['mail_fetch','mail_list','mail_search'])) throw new Error('MCP_TOOLS_REJECTED');
    const listed=await client.callTool({name:'mail_list',arguments:{account,limit:1}},undefined,{timeout:35000});
    if(listed.isError)return {account,status:'MCP_LIST_FAILED',...JSON.parse(listed.content[0].text),keychain};
    const data=listed.structuredContent;
    if(!data.messages.length)return {account,status:'MCP_INBOX_EMPTY',listedCount:0,bodyFetched:false,authAttempts:data.authAttempts,authMethod:data.authMethod,authCommandCount:data.authCommandCount,keychain};
    const fetched=await client.callTool({name:'mail_fetch',arguments:{account,uid:data.messages[0].uid,uidValidity:data.uidValidity}},undefined,{timeout:35000});
    if(fetched.isError)return {account,status:'MCP_BODY_FAILED',...JSON.parse(fetched.content[0].text),keychain};
    const body=fetched.structuredContent;
    return {account,status:'MCP_READONLY_OK',listedCount:1,bodyFetched:true,bodyBytes:body.bodyBytes,readStatePreserved:body.readStatePreserved,authAttempts:body.authAttempts,authMethod:body.authMethod,authCommandCount:body.authCommandCount,keychain};
  }catch{return {account,status:'MCP_START_FAILED',keychain,error:keychain?.error||startupError||'MCP_UNAVAILABLE'};}
  finally{await client.close();}
}
