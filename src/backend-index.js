import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { FixedBackendMail } from './backend-mail.js';
import { createFixedBackendServer } from './backend-server.js';
import { PUBLIC_ACCOUNT } from './mail-protocol.js';
if(process.env.MAIL_MCP_ACCOUNT!==PUBLIC_ACCOUNT){process.stderr.write('ACCOUNT_REJECTED\n');process.exit(1);}
const mail=new FixedBackendMail();const server=createFixedBackendServer(mail);
process.stdin.once('end',()=>mail.close());process.once('SIGTERM',()=>{mail.close();process.exit(0);});
const timer=setTimeout(()=>{mail.close();process.exit(1);},60000);timer.unref();
try{await server.connect(new StdioServerTransport());}catch{mail.close();process.exit(1);}
