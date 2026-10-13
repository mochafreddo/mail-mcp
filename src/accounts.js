import { readConfig, MailError } from './mail.js';
// Public mailbox labels, never actual account identities or company endpoints.
export const ACCOUNTS=Object.freeze({primary:{},secondary:{}});
export function accountConfig(account,env=process.env) {
  if(!Object.hasOwn(ACCOUNTS,account)||(env.MAIL_MCP_ACCOUNT||'primary')!==account) throw new MailError('ACCOUNT_REJECTED');
  return readConfig(env);
}
