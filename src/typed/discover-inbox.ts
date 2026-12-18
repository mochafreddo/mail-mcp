import {openInboxConnection,type ConnectionOptions} from './inbox-connection.ts';
import {MailError,type MailConfig} from './mail.ts';

type CredentialSource=()=>Promise<Pick<MailConfig,'user'|'pass'>>;
type Discovery =
 | {stage:'INBOX';uidValidity:string;uidNext:number}
 | {stage:'CREDENTIAL'|'AUTHENTICATION'|'EXAMINE';error:string};

export async function discoverInbox(readCredential:CredentialSource,clientFactory?:ConnectionOptions['clientFactory']):Promise<Discovery>{
 let settings:MailConfig;
 try{
  const {user,pass}=await readCredential();
  if(typeof user!=='string'||!user||user.length>256||/[\x00-\x20\x7f]/.test(user)||
     typeof pass!=='string'||!pass||pass.length>4096||pass.includes('\0'))throw Error();
  settings={host:'ezmail.bizmeka.com',user,pass};
 }catch{return {stage:'CREDENTIAL',error:'CREDENTIAL_UNAVAILABLE'};}

 let authenticated=false;
 const connection=openInboxConnection({config:()=>settings,clientFactory,onAuthenticated:()=>{authenticated=true;}});
 try{
  return await connection.read<Discovery>(async (client,evidence)=>{
   if(evidence.authCommandCount!==1)return {stage:'AUTHENTICATION',error:'AUTH_FAILED'};
   const {uidNext,responseUidNext,responseUidValidityMatches}=evidence;
   if(!responseUidValidityMatches||uidNext===null||uidNext!==responseUidNext){
    return {stage:'EXAMINE',error:'IMAP_UNAVAILABLE'};
   }
   return {stage:'INBOX',uidValidity:String(client.mailbox.uidValidity),uidNext};
  });
 }catch(error){
  const code=error instanceof MailError&&['AUTH_FAILED','TIMEOUT','READ_ONLY_REQUIRED'].includes(error.code)?error.code:'IMAP_UNAVAILABLE';
  return {stage:authenticated?'EXAMINE':'AUTHENTICATION',error:code};
 }finally{connection.close();}
}
