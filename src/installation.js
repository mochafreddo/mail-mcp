import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,unlinkSync,existsSync,lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {z} from 'zod';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {recoverRegistration,previewRemoval,changeRegistration,detectClients} from './client-registration.js';
import {previewReceiptBoundary} from './receipt-boundary.js';
import {employeeRuntime,employeeNotifications} from './typed/employee-notifications.ts';
import {createStateSchema} from './typed/state-contract.ts';
import {boundarySchema} from './typed/runtime-config.ts';
import {DatabaseSync} from 'node:sqlite';

export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clientId=z.enum(['codex','claude-code','claude-desktop','cursor']);
const receipt=z.strictObject({
  release:z.string(),scope:z.string(),configured:z.boolean(),uidValidity:z.string().optional(),binding:z.string().optional(),
  startBoundary:boundarySchema,retained:z.boolean(),
  registrations:z.partialRecord(clientId,z.uuid()),
  updating:z.string().optional(),removed:z.boolean().optional()
});

function storePath(options) {
  const dir=join(options.home,'.mail-mcp');
  if (existsSync(dir) && realpathSync(dir)!==dir) throw Error('RECEIPT_REJECTED');
  const file=join(dir,'installation.sqlite');
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if (stat && (!stat.isFile() || stat.nlink!==1)) throw Error('RECEIPT_REJECTED');
  return file;
}

function readState(db) {
  const row=db.prepare('SELECT value FROM installation WHERE id=1').get();
  if (row) return receipt.parse(JSON.parse(row.value));
}

async function withInstallation(file,initial,action) {
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS installation(id INTEGER PRIMARY KEY, value TEXT NOT NULL); COMMIT');
    const save=db.prepare('INSERT OR REPLACE INTO installation VALUES(1,?)');
    return await action(readState(db)??initial(),state=>save.run(JSON.stringify(receipt.parse(state))),
      ()=>db.exec('DELETE FROM installation WHERE id=1'));
  } finally {
    db.close();
  }
}

export function verifyRelease(root,release,{platform}) {
  if (release.platform!==platform || release.arch!==process.arch ||
      !/^\d+\.\d+\.\d+$/.test(release.version) || basename(root)!==release.version ||
      resolve(root)!==root || realpathSync(root)!==root) throw Error('RELEASE_REJECTED');
  const pending=new Map(Object.entries(release.files));
  if (!pending.has(release.entry)) throw Error('ENTRY_REJECTED');
  function scan(dir,prefix) {
    for (const name of readdirSync(dir)) {
      const file=join(dir,name);
      const stat=lstatSync(file);
      const relative=prefix+name;
      if (stat.isDirectory()) scan(file,relative+'/');
      else {
        if (!stat.isFile() || stat.nlink!==1 || !pending.has(relative) ||
            createHash('sha256').update(readFileSync(file)).digest('hex')!==pending.get(relative)) {
          throw Error('INTEGRITY_REJECTED');
        }
        pending.delete(relative);
      }
    }
  }
  scan(root,'');
  if (pending.size) throw Error('INCOMPLETE_RELEASE');
  return {command:join(root,release.entry),args:[]};
}

export function setupPlan({release,options},clients,scope) {
  const selected=z.array(clientId).min(1).parse(clients);
  const available=detectClients(options).filter(c=>c.detected);
  if (new Set(selected).size!==selected.length || selected.some(id=>!available.some(c=>c.client===id))) {
    throw Error('CLIENT_UNAVAILABLE');
  }
  if (scope?.choice==='one-year'||scope?.choice==='three-months') {
    const file=storePath(options);
    if (existsSync(file)) {
      const db=new DatabaseSync(file,{readOnly:true});
      try {
        const saved=readState(db);
        if (saved) scope={existing:saved.startBoundary};
      } finally {db.close();}
    }
  }
  const plan={release:digest(release),clients:selected,...previewReceiptBoundary(scope)};
  return {...plan,digest:digest(plan)};
}

export async function invoke(server,args) {
  if (args[0]!=='mail_status') {
    const result=spawnSync(server.command,args,{env:{PATH:'/usr/bin:/bin'},stdio:['ignore','ignore','pipe'],encoding:'utf8',timeout:180000,windowsHide:true});
    const lines=result.stderr?.split(/\r?\n/)??[];
    if (result.status===1 && args[0]==='--setup' && lines.includes('ALREADY_CONFIGURED')) return invoke(server,['--confirm-existing']);
    if (result.status!==0) {
      const codes=['AUTH_FAILED','IMAP_UNAVAILABLE','USER_CANCELLED','KEYCHAIN_UNAVAILABLE','INTEGRITY_REJECTED','CREDENTIAL_REJECTED','DISCOVERY_FAILED'];
      throw Error(codes.find(code=>lines.includes(code))??'LAUNCHER_FAILED');
    }
    return;
  }
  const client=new Client({name:'mail-setup',version:'1'});
  try {
    await client.connect(new StdioClientTransport({...server,env:{PATH:'/usr/bin:/bin'},stderr:'ignore'}),{timeout:35000});
    const result=await client.callTool({name:'mail_status',arguments:{}},undefined,{timeout:35000});
    if (result.isError || result.structuredContent?.ready!==true) throw Error('CHECK_FAILED');
    return result.structuredContent;
  } finally {
    await client.close();
  }
}

async function checkMailbox(run,server,state) {
  const status=await run(server,['mail_status']);
  if (!/^[a-f0-9]{64}$/.test(status.binding) || (state.binding && state.binding!==status.binding) ||
      status.scope!==state.scope || !/^[1-9][0-9]{0,19}$/.test(status.uidValidity) ||
      (state.uidValidity && status.uidValidity!==state.uidValidity)) throw Error('CHECK_FAILED');
  state.uidValidity=status.uidValidity;
  state.binding=status.binding;
}

export async function install(context,plan,confirmation) {
  const {root,release,options,run=invoke}=context;
  const {digest:expected,...details}=plan;
  if (confirmation!==expected || digest(details)!==expected || details.release!==digest(release)) return {stage:'cancelled'};
  const checked=setupPlan(context,plan.clients,{existing:plan.startBoundary});
  if (checked.digest!==expected) return {stage:'cancelled'};
  const server=verifyRelease(root,release,options);
  const file=storePath(options);
  const scope=digest(plan.startBoundary);
  return withInstallation(file,()=>({release:plan.release,scope,startBoundary:plan.startBoundary,retained:false,configured:false,registrations:{}}),async(state,save)=>{
    if (state.updating) throw Error('RECOVERY_REQUIRED');
    if (state.removed) {
      state.release=plan.release;
      if (!state.configured) {
        state.scope=scope;
        state.startBoundary=plan.startBoundary;
      }
      delete state.removed;
    }
    if (state.release!==plan.release || state.scope!==scope) throw Error('INSTALLATION_CONFLICT');
    for (const client of plan.clients) state.registrations[client]??=randomUUID();
    save(state);
    if (!state.configured || !state.binding) {
      const args=state.configured?['--confirm-existing']:
        ['--setup',Buffer.from(JSON.stringify(plan.startBoundary)).toString('base64url')];
      try {
        await run(server,args);
      } catch (error) {
        error.lastCompleted=error.message==='INTEGRITY_REJECTED'?'none':'integrity';
        throw error;
      }
      state.configured=true;
      save(state);
    }
    try {
      await checkMailbox(run,server,state);
    } catch (error) {
      error.lastCompleted='credential';
      throw error;
    }
    save(state);
    for (const client of plan.clients) {
      const status=changeRegistration({...options,client,registrationId:state.registrations[client],
        verifiedServer:server,action:'register',confirmed:true});
      if (status!=='registered') return {stage:'registration',lastCompleted:'mail_status',client,status};
    }
    return {stage:'verified',clients:plan.clients};
  });
}

export async function installedNotifications({root,release,options},raw,parent) {
  return withInstallation(storePath(options),()=>{throw Error('RECEIPT_REQUIRED');},async(state,save)=>{
    if (state.removed || state.updating || !state.configured || !state.binding || !state.uidValidity ||
        state.release!==digest(release) || state.scope!==digest(state.startBoundary)) throw Error('RECOVERY_REQUIRED');
    return employeeNotifications(raw,parent,{
      root,release,options:{home:options.home,platform:options.platform},
      identity:state.binding,uidValidity:state.uidValidity,startBoundary:state.startBoundary,
      retained:state.retained,markRetained:async()=>{
        state.retained=true;
        save(state);
      }
    });
  });
}

function registration(options,state,client,verifiedServer) {
  return {...options,client,verifiedServer,registrationId:state.registrations[client],confirmed:true};
}

function switchClients(options,state,clients,from,to,rollback=false) {
  for (const client of clients) {
    const old=registration(options,state,client,from);
    if (to && previewRemoval(registration(options,state,client,to)).status==='owned') continue;
    const status=to
      ? changeRegistration({...old,action:'replace',replacement:to,rollback})
      : changeRegistration({...old,action:'remove'});
    if (status==='conflict' && to && previewRemoval(registration(options,state,client,to)).status==='owned') continue;
    if (status==='unavailable') throw Error('CLIENT_UNAVAILABLE');
    if (status!=='absent' && status!==(to?'registered':'removed')) throw Error('REGISTRATION_CONFLICT');
  }
}

function ownedHistory({root,options},state) {
  if (!state.binding || !state.uidValidity) return null;
  const config=employeeRuntime({...options,root,identity:state.binding,uidValidity:state.uidValidity,
    startBoundary:state.startBoundary});
  const file=config.statePath;
  if (existsSync(file+'.lock')) throw Error('MONITOR_RUNNING');
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink!==1 || stat.size>1024*1024 || realpathSync(file)!==file) throw Error('STATE_REJECTED');
  const bytes=readFileSync(file);
  try {
    createStateSchema(config).parse(JSON.parse(bytes));
  } catch {
    throw Error('STATE_REJECTED');
  }
  return {file,hash:createHash('sha256').update(bytes).digest('hex')};
}

function preview(context,state,action,next) {
  const {options,root,release}=context;
  if (state.removed && !(state.configured && action==='remove')) return {stage:'absent'};
  if (state.release!==digest(release)) throw Error('WRONG_RELEASE');
  const server=verifyRelease(root,release,options);
  const clients=[];
  const skipped=[];
  const plan={action,root,release:state.release,clients,skipped,scope:state.scope,registrations:state.registrations};
  if (action==='update') {
    verifyRelease(next.root,next.release,options);
    if (!next.release.changes || next.root===root) throw Error('INVALID_UPDATE');
    plan.target=digest(next.release);
    plan.changes=next.release.changes;
    plan.version=next.release.version;
  } else if (action==='remove'||action==='retain') {
    plan.sharedFiles=Object.keys(release.files).map(file=>join(root,file));
    plan.history=action==='remove'?ownedHistory(context,state):'retain';
    plan.credential=action==='remove'?'remove-dedicated':'retain';
  } else if (action!=='repair') throw Error('INVALID_ACTION');
  if (state.updating && state.updating!==plan.target) throw Error('RECOVERY_REQUIRED');
  const target=next && {command:join(next.root,next.release.entry),args:[]};
  for (const client of Object.keys(state.registrations)) {
    const {status,pending,unresolved}=previewRemoval(registration(options,state,client,server));
    const switched=state.updating && target && previewRemoval(registration(options,state,client,target)).status==='owned';
    if (status==='owned'||switched||pending) clients.push(client);
    else if (action!=='repair' && (unresolved || status==='invalid')) throw Error('REGISTRATION_CONFLICT');
    else skipped.push({client,status});
  }
  if (action==='update' && !state.updating) {
    const available=detectClients(options).filter(c=>c.detected);
    if (clients.some(id=>!available.some(c=>c.client===id))) throw Error('CLIENT_UNAVAILABLE');
  }
  return {...plan,digest:digest(plan)};
}

export function maintenancePlan(context,action,next) {
  const file=storePath(context.options);
  if (!existsSync(file)) return {stage:'absent'};
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const state=readState(db);
    return state?preview(context,state,action,next):{stage:'absent'};
  } finally {
    db.close();
  }
}

export async function maintain(context,plan,confirmation,next) {
  const {options,root,release,run=invoke}=context;
  const file=storePath(options);
  if (confirmation!==plan.digest || !confirmation) return {stage:'cancelled'};
  return withInstallation(file,()=>null,async(state,save,clear)=>{
    if (!state) return {stage:'absent'};
    if (state.removed && !(state.configured && plan.action==='remove')) return {stage:'absent'};
    const current=preview(context,state,plan.action,next);
    if (current.digest!==confirmation || digest(plan)!==digest(current)) throw Error('CONFIRMATION_STALE');
    const server={command:join(root,release.entry),args:[]};
    if (plan.action!=='repair') {
      for (const client of current.clients) {
        const entry=registration(options,state,client,server);
        if (!previewRemoval(entry).pending) continue;
        if (!recoverRegistration(entry)) throw Error('REGISTRATION_CONFLICT');
        const restored=previewRemoval(entry);
        const target=state.updating && next && {command:join(next.root,next.release.entry),args:[]};
        if (restored.status!=='owned' && restored.status!=='absent' &&
            !(target && previewRemoval({...entry,verifiedServer:target}).status==='owned')) throw Error('REGISTRATION_CONFLICT');
      }
    }
    if (plan.action==='repair') {
      await run(server,['--repair']);
      await checkMailbox(run,server,state);
      return {stage:'repaired'};
    }
    if (plan.action==='update') {
      const target={command:join(next.root,next.release.entry),args:[]};
      if (!state.updating) {
        await checkMailbox(run,target,state);
        state.updating=plan.target;
        save(state);
      }
      try {
        const available=detectClients(options).filter(c=>c.detected);
        if (current.clients.some(id=>!available.some(c=>c.client===id))) throw Error('CLIENT_UNAVAILABLE');
        switchClients(options,state,current.clients,server,target);
        await checkMailbox(run,target,state);
      } catch {
        switchClients(options,state,current.clients,target,server,true);
        await checkMailbox(run,server,state);
        delete state.updating;
        save(state);
        return {stage:'rolled-back'};
      }
      for (const {client,status} of current.skipped) if (status==='absent') delete state.registrations[client];
      state.release=plan.target;
      delete state.updating;
      save(state);
      return {stage:'updated'};
    }
    if (plan.action==='remove') await run(server,['--remove-credential']);
    switchClients(options,state,current.clients,server,null);
    verifyRelease(root,release,options);
    if (plan.action==='remove') {
      if (current.history) {
        if (digest(ownedHistory(context,state))!==digest(current.history)) throw Error('CONFIRMATION_STALE');
        unlinkSync(current.history.file);
      }
      clear();
    } else {
      state.registrations={};
      state.removed=true;
      save(state);
    }
    return {stage:'system-package-retained'};
  });
}
