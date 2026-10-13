import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { catchupSchemas as boundedSchemas } from './catchup-server.js';

// This is a real MCP initialize -> tools/list -> tools/call exchange.
// Fixed project server script. No credential files, arbitrary executable, or credential tool argument.
export async function callMailTool(request, transportFactory) {
  if(!request || !['mail_list','mail_search','mail_fetch'].includes(request.name)) throw new Error('MCP_INPUT_REJECTED');
  const method=request.name.slice(5);
  const input=boundedSchemas[method].parse(request.arguments);
  if(!transportFactory && input.account!==(process.env.MAIL_MCP_ACCOUNT||'primary')) throw new Error('ACCOUNT_REJECTED');
  const transport=transportFactory?transportFactory(input.account):new StdioClientTransport({
    command:process.execPath,args:[fileURLToPath(new URL('./index.js',import.meta.url))],
    env:Object.fromEntries(['MAIL_IMAP_HOST','MAIL_IMAP_USER','MAIL_IMAP_PASSWORD'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]).concat([['MAIL_MCP_ACCOUNT',input.account]])),stderr:'pipe'
  });
  let safeStatus;
  const allowed=new Set(['ACCOUNT_REJECTED','MCP_START_FAILED']);
  transport.stderr?.on('data',chunk=>{
    const value=String(chunk).trim();if(allowed.has(value)) safeStatus=value;
  });
  const client=new Client({name:'mail-mcp-client',version:'0.3.0'});
  try {
    await client.connect(transport,{timeout:10000});
    const list=await client.listTools({}, {timeout:10000});
    const names=list.tools.map(t=>t.name).sort();
    if(JSON.stringify(names)!==JSON.stringify(['mail_fetch','mail_list','mail_search'])) throw new Error('MCP_TOOLS_REJECTED');
    return await client.callTool({name:request.name,arguments:input},undefined,{timeout:65000});
  } catch {throw new Error(safeStatus||'MCP_UNAVAILABLE');
  } finally {await client.close();}
}
