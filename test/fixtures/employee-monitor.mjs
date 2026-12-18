import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {employeeRuntime} from '../../src/typed/employee-notifications.ts';
import {bindNativeConfig} from '../../src/typed/runtime-config.ts';
import {syntheticInbox} from './catchup-imap.mjs';

if(process.argv.length!==2)throw Error('UNEXPECTED_LAUNCHER_ARGS');
const root=dirname(process.argv[1]);
const home=dirname(root);
const {uidNext,mode}=JSON.parse(readFileSync(join(home,'inbox.json'),'utf8'));
bindNativeConfig(employeeRuntime({
  home,root,platform:'darwin',uidValidity:'777',identity:(mode==='foreign'?'b':'a').repeat(64),
  startBoundary:{date:null,timeZone:'UTC',utc:null}
}));
const {createFixedBackendServer}=await import('../../src/backend-server.js');
const {catchupRead}=await import('../../src/catchup-read.js');
const inbox=syntheticInbox({uidNext,uidValidity:mode==='reset'?778n:777n,body:'plain'});
const server=createFixedBackendServer(catchupRead(inbox));
if(mode!=='missing')server.registerTool('mail_status',{inputSchema:{}},async()=>({content:[],isError:true}));
if(mode==='extra')server.registerTool('extra',{inputSchema:{}},async()=>({content:[]}));
server.server.onclose=()=>inbox.close();
await server.connect(new StdioServerTransport());
