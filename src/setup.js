import {randomUUID} from 'node:crypto';
import {existsSync,readdirSync,rmdirSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter} from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {z} from 'zod';
import {changeRegistration,detectClients,previewRemoval} from './client-registration.js';
import {setupDialogs} from './dialogs.js';
import {installPaths,startCommand} from './install-paths.js';
import {keychainPassword} from './keychain.js';
import {MailError} from './mail.js';
import {address,clientId,deleteReceipt,readReceipt,writeReceipt} from './receipt.js';
import {previewReceiptBoundary} from './receipt-boundary.js';
import {discoverInbox} from './typed/discover-inbox.ts';

function selectScope(current,{since,timeZone}) {
  if (current && !since) return previewReceiptBoundary({existing:current.startBoundary});
  try {
    return previewReceiptBoundary({choice:since,timeZone});
  } catch {
    throw new MailError('INPUT_REJECTED');
  }
}

function selectClients(current,requested,detection) {
  const clients=requested??Object.keys(current?.registrations??{});
  if (!z.array(clientId).safeParse(clients).success) throw new MailError('INPUT_REJECTED');
  if (!clients.length) throw new MailError('CLIENTS_REQUIRED');
  const available=detectClients(detection).filter(({detected})=>detected).map(({client})=>client);
  if (!clients.every(client=>available.includes(client))) throw new MailError('CLIENT_UNAVAILABLE');
  return [...new Set(clients)];
}

async function signIn({ui,discover},account) {
  let username=account,notice;
  while (true) {
    if (!account) username=await ui.askAddress({username,notice});
    if (!address.safeParse(username).success) {
      notice='메일 주소 형식이 올바르지 않습니다.\n\n';
      continue;
    }
    let password;
    try {
      password=await ui.askPassword({username,notice});
    } catch (error) {
      if (error.code!=='PASSWORD_REJECTED') throw error;
      notice='비밀번호는 1자 이상 256자 이하로 입력하세요.\n\n';
      continue;
    }
    const {error,uidValidity}=await discover(async()=>({user:username,pass:password}));
    if (!error) return {username,password,uidValidity};
    if (error!=='AUTH_FAILED') throw new MailError(error);
    notice='로그인하지 못했습니다. 주소, 비밀번호와 비즈메카의 IMAP 사용 설정을 확인하세요.\n\n';
  }
}

function unregister(detection,client,{id,server}) {
  const entry={...detection,client,registrationId:id,verifiedServer:server,confirmed:true};
  if (['removed','absent'].includes(changeRegistration({...entry,action:'remove'}))) return true;
  const left=previewRemoval(entry);
  return left.status==='conflict' && !left.unresolved;
}

export async function install(request,{home,ui,keychain,discover,check,detection}) {
  const paths=installPaths(home);
  const current=readReceipt(paths.receipt);
  const {startBoundary,display:mailSince}=selectScope(current,request);
  const clients=selectClients(current,request.clients,detection);
  const savePassword=await ui.choosePasswordSaving({clients,mailSince});
  const {username,password,uidValidity}=await signIn({ui,discover},current?.username);
  if (current && current.uidValidity!==uidValidity) await ui.confirmNewMailbox();

  if (savePassword) await keychain.save(password);
  else await keychain.remove();
  const registrations=current?.registrations??{};
  const record=()=>writeReceipt(paths.receipt,{username,uidValidity,startBoundary,savePassword,registrations});
  record();

  const server=startCommand(paths.app);
  await check(server,savePassword);
  const statuses={};
  for (const client of clients) {
    const old=registrations[client];
    if (old && !isDeepStrictEqual(old.server,server) && !unregister(detection,client,old)) {
      statuses[client]='conflict';
      continue;
    }
    registrations[client]={id:old?.id??randomUUID(),server};
    record();
    statuses[client]=changeRegistration({...detection,client,registrationId:registrations[client].id,
      verifiedServer:server,action:'register',confirmed:true});
  }
  for (const client of Object.keys(registrations).filter(client=>!clients.includes(client))) {
    if (unregister(detection,client,registrations[client])) {
      delete registrations[client];
      record();
      statuses[client]='removed';
    } else statuses[client]='conflict';
  }
  const done=Object.values(statuses).every(status=>['registered','removed'].includes(status));
  return {stage:done?'installed':'incomplete',clients:statuses,mailSince,passwordSaved:savePassword};
}

export async function remove({home,ui,keychain,detection}) {
  const paths=installPaths(home);
  const receipt=readReceipt(paths.receipt);
  const registrations=receipt?.registrations??{};
  await ui.confirmRemoval({clients:Object.keys(registrations)});
  await keychain.remove();
  for (const [client,registration] of Object.entries(registrations)) {
    if (!unregister(detection,client,registration)) continue;
    delete registrations[client];
    writeReceipt(paths.receipt,receipt);
  }
  const left=Object.keys(registrations);
  if (left.length) return {stage:'incomplete',clients:left};
  deleteReceipt(paths.receipt);
  for (const path of paths.copies) rmSync(path,{recursive:true,force:true});
  if (existsSync(paths.base) && !readdirSync(paths.base).length) rmdirSync(paths.base);
  return {stage:'removed'};
}

export async function checkServer(server,saved) {
  const client=new Client({name:'mail-setup',version:'1'});
  try {
    await client.connect(new StdioClientTransport({...server,stderr:'ignore'}));
    const {tools}=await client.listTools();
    const ready=saved?(await client.callTool({name:'mail_status',arguments:{}})).structuredContent?.ready===true
      :tools.some(({name})=>name==='mail_status');
    if (!ready) throw Error();
  } catch {
    throw new MailError('CHECK_FAILED');
  } finally {
    await client.close();
  }
}

function readArguments() {
  try {
    const {positionals,values}=parseArgs({allowPositionals:true,options:{
      clients:{type:'string'},since:{type:'string'},'time-zone':{type:'string'}
    }});
    const action=z.tuple([z.enum(['install','remove'])]).parse(positionals)[0];
    return {action,request:{clients:values.clients?.split(','),since:values.since,timeZone:values['time-zone']}};
  } catch {
    throw new MailError('INPUT_REJECTED');
  }
}

if (import.meta.main) {
  let result;
  try {
    const {action,request}=readArguments();
    const home=homedir();
    const context={home,ui:setupDialogs,keychain:keychainPassword(),discover:discoverInbox,check:checkServer,
      detection:{platform:process.platform,home,binDirs:(process.env.PATH??'').split(delimiter),appDirs:['/Applications']}};
    result=action==='remove'?await remove(context):await install(request,context);
  } catch (error) {
    result={stage:'stopped',code:error instanceof MailError?error.code:'SETUP_FAILED'};
  }
  console.log(JSON.stringify(result));
  if (!['installed','removed'].includes(result.stage)) process.exitCode=1;
}
