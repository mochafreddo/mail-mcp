import {MailError,readConfig} from './mail.ts';
import {readRuntimeConfig} from './runtime-config.ts';
export function accountConfig(account:unknown,env:NodeJS.ProcessEnv=process.env){
 if(account!==readRuntimeConfig(env).accountId)throw new MailError('ACCOUNT_REJECTED');
 return readConfig(env);
}
