import {join} from 'node:path';
import {MailError} from './mail.js';
import {runCommand} from './run-command.js';

const security='/usr/bin/security';
const item=['-s','io.github.mochafreddo.mail-mcp','-a','mailbox'];
const NOT_FOUND=44;

export const loginKeychain=home=>join(home,'Library/Keychains/login.keychain-db');

export function keychainPassword(file) {
  async function read() {
    const {status,stdout}=await runCommand(security,['find-generic-password',...item,'-w',file]);
    return status===0?Buffer.from(stdout,'base64').toString('utf8'):null;
  }
  return {
    read,
    async save(password) {
      // security -i reads the command from stdin, which keeps the password out of process arguments.
      const command=['add-generic-password','-U',...item,'-w',Buffer.from(password).toString('base64'),
        '"'+file.replace(/[\\"]/g,'\\$&')+'"'].join(' ');
      await runCommand(security,['-i'],{input:command+'\n'});
      if (await read()!==password) throw new MailError('KEYCHAIN_UNAVAILABLE');
    },
    async remove() {
      const {status}=await runCommand(security,['delete-generic-password',...item,file]);
      if (status!==0 && status!==NOT_FOUND) throw new MailError('KEYCHAIN_UNAVAILABLE');
    }
  };
}
