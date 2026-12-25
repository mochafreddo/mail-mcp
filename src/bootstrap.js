// Runs before the dependencies exist, so it can import only Node modules and files that do the same.
import {spawnSync} from 'node:child_process';
import {constants,copyFileSync,cpSync,existsSync,mkdirSync,renameSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {installPaths,startCommand} from './install-paths.js';

const source=fileURLToPath(new URL('../',import.meta.url));
const {base,app,next,previous,lock}=installPaths(homedir());
const setupArguments=process.argv.slice(2);

function holdLock() {
  mkdirSync(base,{recursive:true,mode:0o700});
  const holder=new DatabaseSync(lock,{timeout:0});
  try {
    // The system releases this lock when the process ends, even after a crash.
    holder.exec('BEGIN EXCLUSIVE');
  } catch {
    throw Error('SETUP_RUNNING');
  }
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
  for (const path of [next,previous]) rmSync(path,{recursive:true,force:true});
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

function runSetup(copy) {
  const {command,args}=startCommand(copy,'setup.js');
  return spawnSync(command,[...args,...setupArguments],{stdio:'inherit'}).status??1;
}

function run() {
  const removing=setupArguments[0]==='remove';
  if (!existsSync(app) && existsSync(previous)) renameSync(previous,app);
  if (removing && existsSync(app)) return runSetup(app);
  buildCopy();
  if (removing) return runSetup(next);
  replaceCopy();
  return runSetup(app);
}

try {
  const holder=holdLock();
  try {
    process.exitCode=run();
  } finally {
    rmSync(next,{recursive:true,force:true});
    holder.close();
  }
} catch (error) {
  const code=/^(SETUP|DEPENDENCY)_[A-Z]+$/.test(error.message)?error.message:'COPY_FAILED';
  console.log(JSON.stringify({stage:'stopped',code}));
  process.exitCode=1;
}
