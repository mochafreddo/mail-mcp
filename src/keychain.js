import {MailError} from './mail.js';
import {runCommand} from './run-command.js';

const security='/usr/bin/security';
const item=['-s','io.github.mochafreddo.mail-mcp','-a','mailbox'];
const NOT_FOUND=44;

export function keychainPassword(keychain=[]) {
  async function read() {
    const {status,stdout}=await runCommand(security,['find-generic-password',...item,'-w',...keychain]);
    return status===0?Buffer.from(stdout,'base64').toString('utf8'):null;
  }
  return {
    read,
    async save(password) {
      // security -i reads the command from stdin, which keeps the password out of process arguments.
      const command=['add-generic-password','-U',...item,'-w',Buffer.from(password).toString('base64'),...keychain].join(' ');
      await runCommand(security,['-i'],{input:command+'\n'});
      if (await read()!==password) throw new MailError('KEYCHAIN_UNAVAILABLE');
    },
    async remove() {
      const {status}=await runCommand(security,['delete-generic-password',...item,...keychain]);
      if (status!==0 && status!==NOT_FOUND) throw new MailError('KEYCHAIN_UNAVAILABLE');
    }
  };
}
