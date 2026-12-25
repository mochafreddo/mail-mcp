// Runs before the dependencies exist, so it can import only Node modules and files that do the same.
import {spawnSync} from 'node:child_process';
import {constants,copyFileSync,cpSync,existsSync,mkdirSync,renameSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {installPaths,startCommand} from './install-paths.js';

const source=fileURLToPath(new URL('../',import.meta.url));
const {base,app,next,previous}=installPaths(homedir());

function installDependencies() {
  const npm=join(process.execPath,'../../lib/node_modules/npm/bin/npm-cli.js');
  const cache=join(next,'npm-cache');
  const {status,stderr}=spawnSync(process.execPath,['--use-system-ca',npm,'ci','--omit=dev','--ignore-scripts',
    '--no-audit','--no-fund','--cache',cache],{cwd:next,encoding:'utf8'});
  if (status!==0) return /code (EINTEGRITY|EUSAGE)/.test(stderr)?'DEPENDENCY_REJECTED':'DEPENDENCY_UNAVAILABLE';
  rmSync(cache,{recursive:true});
}

function buildCopy() {
  mkdirSync(next,{mode:0o700});
  for (const name of ['src','package.json','package-lock.json']) cpSync(join(source,name),join(next,name),{recursive:true});
  copyFileSync(process.execPath,join(next,'node'),constants.COPYFILE_FICLONE);
  return installDependencies();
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

function prepare() {
  try {
    mkdirSync(base,{recursive:true,mode:0o700});
    if (!existsSync(app) && existsSync(previous)) renameSync(previous,app);
    for (const path of [next,previous]) rmSync(path,{recursive:true,force:true});
    const code=buildCopy();
    if (!code) replaceCopy();
    return code;
  } catch {
    return 'COPY_FAILED';
  } finally {
    rmSync(next,{recursive:true,force:true});
  }
}

const code=prepare();
if (code) {
  console.log(JSON.stringify({stage:'stopped',code}));
  process.exitCode=1;
} else {
  const {command,args}=startCommand(app,'setup.js');
  process.exitCode=spawnSync(command,[...args,...process.argv.slice(2)],{stdio:'inherit'}).status??1;
}
