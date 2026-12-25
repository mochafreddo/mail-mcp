import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import path from 'node:path';
import {openInboxConnection} from './inbox-connection.js';
import {installPaths} from './install-paths.js';
import {MailError} from './mail.js';
import {bindNativeConfig} from './typed/runtime-config.ts';

const host='ezmail.bizmeka.com';

function reconnectingInbox(open) {
  let inbox=open(),last=Promise.resolve(),ended=false;
  async function readOrReconnect(operation) {
    const reused=inbox.diagnostics().attempts>0;
    try {
      return await inbox.read(operation);
    } catch(error) {
      if (!reused || ended || !['IMAP_UNAVAILABLE','SESSION_CLOSED'].includes(error.code)) throw error;
      inbox=open();
      return inbox.read(operation);
    }
  }
  return {
    read(operation) {
      const next=last.then(()=>readOrReconnect(operation));
      last=next.catch(()=>{});
      return next;
    },
    close() {
      ended=true;
      inbox.close();
    }
  };
}

function passwordInbox({savedPassword,askPassword,open,wait}) {
  const closing=new AbortController();
  let opening,session,useSaved=true;
  async function signIn() {
    const saved=useSaved?await savedPassword():null;
    useSaved=false;
    const password=saved??await askPassword(closing.signal);
    if (closing.signal.aborted) throw new MailError('SESSION_CLOSED');
    session={password,inbox:reconnectingInbox(()=>open(password))};
    return session;
  }
  function opened() {
    opening??=signIn().catch(error=>{
      opening=undefined;
      throw error;
    });
    const {promise,reject}=Promise.withResolvers();
    const timer=setTimeout(()=>reject(new MailError('PASSWORD_PENDING')),wait);
    return Promise.race([opening,promise]).finally(()=>clearTimeout(timer));
  }
  return {
    get password() {return session?.password??'';},
    async read(operation) {
      const current=await opened();
      try {
        return await current.inbox.read(operation);
      } catch(error) {
        if (error.code==='AUTH_FAILED' && current===session) opening=session=undefined;
        throw error;
      }
    },
    close() {
      closing.abort();
      session?.inbox.close();
    }
  };
}

function employeeConfig({username,uidValidity,startBoundary}) {
  const {base,app}=installPaths(homedir());
  return {
    version:1,accountId:'primary',username:createHash('sha256').update(username).digest('hex'),
    host,mailbox:'INBOX',installRoot:app,keychainPath:path.join(base,'unused'),keychainService:'unused',itemLabel:'unused',
    statePath:path.join(base,'unused'),expectedUidValidity:uidValidity,statePolicy:'resume-only',startBoundary
  };
}

export async function serveEmployee(receipt,transport,{askPassword,savedPassword,connect=openInboxConnection,wait=25000}) {
  bindNativeConfig(employeeConfig(receipt));
  const {catchupRead}=await import('./catchup-read.js');
  const {createFixedBackendServer,failureCode}=await import('./backend-server.js');
  const inbox=passwordInbox({savedPassword,askPassword,wait,
    open:pass=>connect({config:()=>({host,user:receipt.username,pass})})});
  const mail=catchupRead(inbox);
  const server=createFixedBackendServer(mail,{get secret() {return inbox.password;}});
  server.registerTool('mail_status',{
    description:'Check read-only INBOX access without reading messages. The first mail call can open a password dialog on the user\'s screen. On PASSWORD_PENDING, ask the user to answer it, then call again. Never ask for the password in chat.',
    inputSchema:{},annotations:{readOnlyHint:true,destructiveHint:false}
  },async()=>{
    try {
      const {uidNext}=await mail.inspect();
      if (!Number.isSafeInteger(uidNext) || uidNext<1 || uidNext>4294967296) throw new MailError('IMAP_UNAVAILABLE');
      return {content:[{type:'text',text:'INBOX_READY'}],structuredContent:{ready:true}};
    } catch(error) {
      return {isError:true,content:[{type:'text',text:JSON.stringify({error:failureCode(error)})}]};
    }
  });
  server.server.onclose=()=>inbox.close();
  await server.connect(transport);
  return server;
}
