import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {withNativeChannel} from './employee-channel.js';
import {prepareProfile,serveEmployee} from './employee-session.js';

try {
  const args=process.argv.slice(2);
  await withNativeChannel(async credentials=>{
    if (args.length) return prepareProfile(credentials,args);
    const server=await serveEmployee(credentials,new StdioServerTransport());
    process.stdin.once('end',()=>server.close());
    process.once('SIGTERM',()=>server.close());
  });
} catch (error) {
  const safe=['ALREADY_CONFIGURED','PROFILE_REQUIRED','UIDVALIDITY_RESET_REQUIRED','AUTH_FAILED',
    'TIMEOUT','READ_ONLY_REQUIRED','IMAP_UNAVAILABLE','CREDENTIAL_REJECTED'];
  process.stderr.write((safe.includes(error.message)?error.message:'SETUP_REJECTED')+'\n');
  process.exitCode=1;
}
