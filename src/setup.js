import {readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {delimiter,join} from 'node:path';
import {z} from 'zod';
import {detectClients} from './client-registration.js';
import {install,installedNotifications,maintain,maintenancePlan,setupPlan} from './installation.js';

const manifest=z.strictObject({
  version:z.string().regex(/^\d+\.\d+\.\d+$/), platform:z.enum(['darwin','win32']),
  arch:z.enum(['x64','arm64']), entry:z.string(), changes:z.string().min(1).max(2000),
  files:z.record(z.string(),z.string().regex(/^[a-f0-9]{64}$/))
});

export function trustedRelease(file,pin) {
  const bytes=readFileSync(file);
  if (createHash('sha256').update(bytes).digest('hex')!==pin) throw Error('UNTRUSTED_MANIFEST');
  return manifest.parse(JSON.parse(bytes));
}

function context({file,pin},options) {
  const release=trustedRelease(file,pin);
  if (options.platform!=='darwin'||release.platform!=='darwin') throw Error('PLATFORM_UNVERIFIED');
  if (release.entry!=='MailMCP.app/Contents/MacOS/MailMCP') throw Error('INVALID_LAUNCHER');
  return {options,root:join('/Library/MailMCP',release.version),release};
}

export function notifyInstalled(active,raw,parent) {
  return installedNotifications(context(active,{platform:process.platform,home:realpathSync(homedir())}),raw,parent);
}

export async function setup(request) {
  const options={platform:process.platform,home:realpathSync(homedir()),current:request.current,
    binDirs:(process.env.PATH??'').split(delimiter),appDirs:['/Applications']};
  if (request.action==='detect') return detectClients(options).map(({client,detected,suggested})=>({client,detected,suggested}));
  const active=context(request.active,options);
  if (request.action==='setup') {
    const plan=request.confirmation && request.plan
      ? request.plan : setupPlan(active,request.clients,request.scope);
    if (!request.confirmation) return plan;
    return install(active,plan,request.confirmation);
  }
  const next=request.action==='update'?context(request.next,options):undefined;
  const plan=maintenancePlan(active,request.action,next);
  if (!request.confirmation || plan.stage==='absent') return plan;
  return maintain(active,plan,request.confirmation,next);
}

if (import.meta.main) {
  try {
    const request=JSON.parse(readFileSync(0,'utf8'));
    console.log(JSON.stringify(await setup(request)));
  } catch (error) {
    const known=['AUTH_FAILED','IMAP_UNAVAILABLE','USER_CANCELLED','KEYCHAIN_UNAVAILABLE','DISCOVERY_FAILED','CREDENTIAL_REJECTED','UNTRUSTED_MANIFEST','PLATFORM_UNVERIFIED','INVALID_LAUNCHER','CLIENT_UNAVAILABLE',
      'INTEGRITY_REJECTED','RELEASE_REJECTED','CHECK_FAILED','LAUNCHER_FAILED','RECOVERY_REQUIRED',
      'MONITOR_RUNNING','STATE_REJECTED','REGISTRATION_CONFLICT','CONFIRMATION_STALE','INSTALLATION_CONFLICT','WRONG_RELEASE'];
    console.log(JSON.stringify({stage:'stopped',lastCompleted:error.lastCompleted??'none',code:known.includes(error.message)?error.message:'SETUP_REJECTED'}));
    process.exitCode=1;
  }
}
