import {MailError,readConfig} from './mail.ts';
// The tool account is an alias; connection settings come only from the administrator environment.
export const ACCOUNTS=Object.freeze({primary:Object.freeze({port:993})});
export function accountConfig(account:unknown,env:NodeJS.ProcessEnv=process.env){
 if(account!=='primary'||env.MAIL_MCP_ACCOUNT!=='primary')throw new MailError('ACCOUNT_REJECTED');
 return readConfig(env);
}
