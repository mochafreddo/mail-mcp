import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CatchupMail } from './catchup-mail.js';
import { createCatchupServer } from './catchup-server.js';
import { accountConfig, ACCOUNTS } from './accounts.js';
const account=process.env.MAIL_MCP_ACCOUNT||'primary';
if(!ACCOUNTS[account]){process.stderr.write('ACCOUNT_REJECTED\n');process.exit(1);}
try {await createCatchupServer(new CatchupMail({config:()=>accountConfig(account)}),account).connect(new StdioServerTransport());}
catch {process.stderr.write('MCP_START_FAILED\n');process.exit(1);}
