try{
const {StdioServerTransport}=await import('@modelcontextprotocol/sdk/server/stdio.js');
const {FixedBackendMail}=await import('./backend-mail.js');
const {createFixedBackendServer}=await import('./backend-server.js');
const {PUBLIC_ACCOUNT}=await import('./mail-protocol.js');
if(process.env.MAIL_MCP_ACCOUNT!==PUBLIC_ACCOUNT){process.stderr.write('ACCOUNT_REJECTED\n');process.exit(1);}
const mail=new FixedBackendMail();const server=createFixedBackendServer(mail);
process.stdin.once('end',()=>mail.close());process.once('SIGTERM',()=>{mail.close();process.exit(0);});
const timer=setTimeout(()=>{mail.close();process.exit(1);},60000);timer.unref();
try{await server.connect(new StdioServerTransport());}catch{mail.close();process.exit(1);}

}catch{process.stderr.write('CONFIG_OR_RUNTIME_REJECTED\n');process.exitCode=1;}
