try{
const {StdioServerTransport}=await import('@modelcontextprotocol/sdk/server/stdio.js');
const {openInboxConnection}=await import('./inbox-connection.js');
const {catchupRead}=await import('./catchup-read.js');
const {accountConfig}=await import('./accounts.js');
const {createFixedBackendServer}=await import('./backend-server.js');
const {PUBLIC_ACCOUNT}=await import('./mail-protocol.js');
if(process.env.MAIL_MCP_ACCOUNT!==PUBLIC_ACCOUNT){process.stderr.write('ACCOUNT_REJECTED\n');process.exit(1);}
const connection=openInboxConnection({config:()=>accountConfig(PUBLIC_ACCOUNT)});const server=createFixedBackendServer(catchupRead(connection));
process.stdin.once('end',()=>connection.close());process.once('SIGTERM',()=>{connection.close();process.exit(0);});
const timer=setTimeout(()=>{connection.close();process.exit(1);},60000);timer.unref();
try{await server.connect(new StdioServerTransport());}catch{connection.close();process.exit(1);}

}catch{process.stderr.write('CONFIG_OR_RUNTIME_REJECTED\n');process.exitCode=1;}
