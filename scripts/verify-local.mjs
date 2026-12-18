import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const {dependencies,devDependencies}=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
for (const name of Object.keys({...dependencies,...devDependencies})) {
  if (!existsSync(join(root,'node_modules',name,'package.json'))) {
    console.error('DEPENDENCY_MISSING',name);
    process.exit(1);
  }
}

function run(args) {
  const result=spawnSync(process.execPath,args,{
    cwd:root,stdio:'inherit',env:{...process.env,pnpm_config_offline:'true'}
  });
  if (result.error) throw result.error;
  if (result.status!==0) process.exit(result.status??1);
}

run(['node_modules/typescript/bin/tsc','--noEmit']);
run(['--import','./test/setup.mjs','--test','test/*.test.js']);
