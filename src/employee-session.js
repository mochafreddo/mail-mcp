import {createHash} from 'node:crypto';
import path from 'node:path';
import {homedir} from 'node:os';
import {discoverInbox} from './typed/discover-inbox.ts';
import {openInboxConnection} from './inbox-connection.js';
import {boundarySchema, bindNativeConfig} from './typed/runtime-config.ts';
import {profileSchema} from './employee-channel.js';

export async function prepareProfile({username,password,profile},args,discover=discoverInbox) {
  let startBoundary;
  if (args.length===2 && args[0]==='--setup') {
    if (profile) throw Error('ALREADY_CONFIGURED');
    const bytes=Buffer.from(args[1],'base64url');
    if (bytes.length>1024 || bytes.toString('base64url')!==args[1]) throw Error('CONFIG_REJECTED');
    startBoundary=boundarySchema.parse(JSON.parse(bytes.toString('utf8')));
  } else if (args.length===1 && args[0]==='--repair') {
    if (!profile) throw Error('PROFILE_REQUIRED');
    startBoundary=profile.startBoundary;
  } else throw Error('CONFIG_REJECTED');
  const result=await discover(async()=>({user:username,pass:password}));
  if (result.error) throw Error(result.error);
  if (profile && profile.uidValidity!==result.uidValidity) throw Error('UIDVALIDITY_RESET_REQUIRED');
  return profileSchema.parse({username,uidValidity:result.uidValidity,startBoundary});
}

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

export async function serveEmployee({username,password,profile},transport,connect=openInboxConnection) {
  if (!profile || profile.username!==username) throw Error('PROFILE_REQUIRED');
  const host='ezmail.bizmeka.com';
  const identity=createHash('sha256').update(username).digest('hex');
  const runtime=path.dirname(process.execPath);
  const root=process.platform==='darwin'?path.resolve(runtime,'../../..'):runtime;
  const {employeeRuntime}=await import('./typed/employee-notifications.ts');
  bindNativeConfig(employeeRuntime({home:homedir(),platform:process.platform,root,identity,
    uidValidity:profile.uidValidity,startBoundary:profile.startBoundary}));
  const {catchupRead}=await import('./catchup-read.js');
  const {createFixedBackendServer}=await import('./backend-server.js');
  const inbox=reconnectingInbox(()=>connect({config:()=>({host,user:username,pass:password})}));
  const mail=catchupRead(inbox);
  const server=createFixedBackendServer(mail,{secret:password});
  server.registerTool('mail_status',{
    description:'Check read-only INBOX access without reading messages.',
    inputSchema:{},annotations:{readOnlyHint:true,destructiveHint:false}
  },async()=>{
    try {
      const {uidNext}=await mail.inspect();
      if (!Number.isSafeInteger(uidNext)||uidNext<1||uidNext>4294967296) throw Error();
      return {content:[{type:'text',text:'INBOX_READY'}],structuredContent:{ready:true,binding:identity,scope:createHash('sha256').update(JSON.stringify(profile.startBoundary)).digest('hex'),uidValidity:profile.uidValidity}};
    } catch {
      return {isError:true,content:[{type:'text',text:'INBOX_UNAVAILABLE'}]};
    }
  });
  server.server.onclose=()=>inbox.close();
  await server.connect(transport);
  return server;
}
