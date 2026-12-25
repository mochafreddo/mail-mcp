import {homedir} from 'node:os';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {askPassword} from './dialogs.js';
import {serveEmployee} from './employee-session.js';
import {installPaths} from './install-paths.js';
import {keychainPassword,loginKeychain} from './keychain.js';
import {MailError} from './mail.js';
import {readReceipt} from './receipt.js';

try {
  const home=homedir();
  const receipt=readReceipt(installPaths(home).receipt);
  if (!receipt) throw new MailError('SETUP_REQUIRED');
  const {username,savePassword}=receipt;
  const server=await serveEmployee(receipt,new StdioServerTransport(),{
    savedPassword:async()=>savePassword?keychainPassword(loginKeychain(home)).read():null,
    askPassword:signal=>askPassword({username,signal})
  });
  process.stdin.once('end',()=>server.close());
  process.once('SIGTERM',()=>server.close());
} catch (error) {
  process.stderr.write((error instanceof MailError?error.code:'START_FAILED')+'\n');
  process.exitCode=1;
}
