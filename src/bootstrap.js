// Runs before the dependencies exist, so it can import only Node modules and files that do the same.
import {spawnSync} from 'node:child_process';
import {constants,copyFileSync,cpSync,existsSync,mkdirSync,renameSync,rmdirSync,rmSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {installPaths} from './install-paths.js';

const source=fileURLToPath(new URL('../',import.meta.url));
const {base,app,next,previous,lock,receipt}=installPaths(homedir());

function readArguments() {
  try {
    const {positionals:[action,...rest],values}=parseArgs({allowPositionals:true,options:{
      clients:{type:'string'},since:{type:'string'},'time-zone':{type:'string'}
    }});
    if (['install','remove'].includes(action) && !rest.length) {
      return {action,request:{clients:values.clients?.split(','),since:values.since,timeZone:values['time-zone']}};
    }
  } catch {}
  throw Error('INPUT_REJECTED');
}

function holdLock() {
  mkdirSync(base,{recursive:true,mode:0o700});
  const holder=new DatabaseSync(lock,{timeout:0});
  const opened=statSync(lock,{throwIfNoEntry:false})?.ino;
  try {
    // The system releases this lock when the process ends, even after a crash.
    holder.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE');
  } catch {
    throw Error('SETUP_RUNNING');
  }
  // The previous run deletes the file when it leaves nothing installed. A lock on a deleted file keeps nobody out.
  if (!opened || statSync(lock,{throwIfNoEntry:false})?.ino!==opened) throw Error('SETUP_RUNNING');
  return holder;
}

function installDependencies() {
  const npm=join(process.execPath,'../../lib/node_modules/npm/bin/npm-cli.js');
  const cache=join(next,'npm-cache');
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^npm_config_/i.test(name)));
  const {status,stderr}=spawnSync(process.execPath,['--use-system-ca',npm,'ci','--omit=dev','--ignore-scripts',
    '--no-audit','--no-fund','--cache',cache,'--userconfig',join(next,'no-user-config')],{cwd:next,encoding:'utf8',env});
  if (status!==0) throw Error(/code (EINTEGRITY|EUSAGE)/.test(stderr)?'DEPENDENCY_REJECTED':'DEPENDENCY_UNAVAILABLE');
  rmSync(cache,{recursive:true});
}

function buildCopy() {
  rmSync(next,{recursive:true,force:true});
  mkdirSync(next,{mode:0o700});
  for (const name of ['src','package.json','package-lock.json']) cpSync(join(source,name),join(next,name),{recursive:true});
  copyFileSync(process.execPath,join(next,'node'),constants.COPYFILE_FICLONE);
  installDependencies();
}

function replaceCopy() {
  if (existsSync(app)) renameSync(app,previous);
  try {
    renameSync(next,app);
  } catch (error) {
    if (existsSync(previous)) renameSync(previous,app);
    throw error;
  }
  rmSync(previous,{recursive:true,force:true});
}

async function run({action,request}) {
  if (existsSync(app)) rmSync(previous,{recursive:true,force:true});
  else if (existsSync(previous)) renameSync(previous,app);
  let copy=app;
  if (action==='install') {
    buildCopy();
    replaceCopy();
  } else if (!existsSync(app)) {
    buildCopy();
    copy=next;
  }
  const {runSetup}=await import(pathToFileURL(join(copy,'src/setup.js')));
  return runSetup(action,request);
}

function cleanUp() {
  rmSync(next,{recursive:true,force:true});
  if (existsSync(app) || existsSync(receipt)) return;
  // Another run can start once the lock file is gone, so nothing else may follow except the empty directory.
  rmSync(lock);
  try {
    rmdirSync(base);
  } catch {}
}

let result;
try {
  const command=readArguments();
  const holder=holdLock();
  try {
    result=await run(command);
  } finally {
    cleanUp();
    holder.close();
  }
} catch (error) {
  const code=/^(INPUT|SETUP|DEPENDENCY)_[A-Z]+$/.test(error.message)?error.message:'COPY_FAILED';
  result={stage:'stopped',code};
}
console.log(JSON.stringify(result));
if (!['installed','removed'].includes(result.stage)) process.exitCode=1;
