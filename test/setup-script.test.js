import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const project=fileURLToPath(new URL('../',import.meta.url));
const pinned=readFileSync(join(project,'node.sha256'),'utf8');
const [,version]=pinned.match(/node-(v[\d.]+)-darwin/);
const archive=`node-${version}-darwin-${process.arch}.tar.gz`;
const hash=(algorithm,file,encoding)=>createHash(algorithm).update(readFileSync(file)).digest(encoding);

function fixture(t) {
  const root=mkdtempSync(join(realpathSync(tmpdir()),'mail setup-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const [home,source,bin]=['home','source','bin'].map(name=>join(root,name));
  const base=join(home,'.mail-mcp');
  const pack=(name,files)=>{
    for(const [file,text,mode] of files) {
      mkdirSync(join(root,name,file,'..'),{recursive:true});
      writeFileSync(join(root,name,file),text,{mode});
    }
    const output=join(root,name+'.tgz');
    assert.equal(spawnSync('tar',['-czf',output,'-C',root,name]).status,0);
    return output;
  };
  // The fixture archive holds a small script that starts this test's Node.
  const runtime=pack('node',[['bin/node',`#!/bin/sh\nexec "${process.execPath}" "$@"\n`,0o755]]);
  const dependency=pack('package',[['package.json','{"name":"dep","version":"1.0.0","type":"module","exports":"./index.js"}'],
    ['index.js','export default "dependency";\n']]);
  mkdirSync(home);
  mkdirSync(bin);
  mkdirSync(join(source,'src'),{recursive:true});
  for(const name of ['setup.sh','src/bootstrap.js','src/install-paths.js']) cpSync(join(project,name),join(source,name));
  writeFileSync(join(source,'src/setup.js'),`import dep from 'dep';
console.log(JSON.stringify({args:process.argv.slice(2),dep,runtime:process.execPath}));\n`);
  const dependencies={dep:'file:'+dependency};
  const lock=integrity=>writeFileSync(join(source,'package-lock.json'),JSON.stringify({name:'mail-mcp',version:'1.0.0',lockfileVersion:3,
    packages:{'':{name:'mail-mcp',version:'1.0.0',dependencies},'node_modules/dep':{version:'1.0.0',resolved:dependencies.dep,integrity}}}));
  const pin=digest=>writeFileSync(join(source,'node.sha256'),`${digest}  ${archive}\n`);
  writeFileSync(join(source,'package.json'),JSON.stringify({name:'mail-mcp',version:'1.0.0',type:'module',dependencies}));
  lock('sha512-'+hash('sha512',dependency,'base64'));
  pin(hash('sha256',runtime,'hex'));
  writeFileSync(join(bin,'curl'),`#!/bin/sh
echo "$@" >> '${root}/requests'
while [ "$1" != -o ]; do shift; done
cp '${runtime}' "$2"\n`,{mode:0o755});
  return {
    base,source,lock,pin,
    app:join(base,'app'),
    requests:()=>existsSync(join(root,'requests'))?readFileSync(join(root,'requests'),'utf8'):'',
    run(...args) {
      const result=spawnSync('/bin/sh',[join(source,'setup.sh'),...args],{encoding:'utf8',
        env:{HOME:home,TMPDIR:root,PATH:bin+':/usr/bin:/bin'}});
      return {status:result.status,output:JSON.parse(result.stdout),stderr:result.stderr};
    },
    installOld(directory='app') {
      mkdirSync(join(base,directory),{recursive:true});
      writeFileSync(join(base,directory,'old'),'old copy');
    }
  };
}

test('the pinned runtime is the one development uses',()=>{
  assert.match(readFileSync(join(project,'mise.toml'),'utf8'),new RegExp(`^node = "${version.slice(1)}"$`,'m'));
  assert.deepEqual(pinned.trim().split('\n').map(line=>line.replace(/^[a-f0-9]{64} {2}/,'')),
    [`node-${version}-darwin-arm64.tar.gz`,`node-${version}-darwin-x64.tar.gz`,`node-${version}-win-x64.zip`]);
});

test('setup installs a private copy and replaces the previous one',t=>{
  const f=fixture(t);
  f.installOld();
  f.installOld('app.new');
  const {status,output,stderr}=f.run('install','--clients','codex','--time-zone','Asia/Seoul');
  assert.equal(status,0,stderr);
  assert.deepEqual(output,{args:['install','--clients','codex','--time-zone','Asia/Seoul'],dep:'dependency',runtime:join(f.app,'node')});
  assert.match(f.requests(),new RegExp(`https://nodejs.org/dist/${version}/${archive}`));
  assert.deepEqual(readdirSync(f.base),['app']);
  assert.deepEqual(readdirSync(f.app).sort(),['node','node_modules','package-lock.json','package.json','src']);

  const removal=f.run('remove');
  assert.deepEqual(removal.output.args,['remove']);
  assert.equal(f.requests().trim().split('\n').length,1,'removal uses the installed copy');
});

for(const [name,code,spoil] of [
  ['a Node archive with another hash','RUNTIME_REJECTED',f=>f.pin('0'.repeat(64))],
  ['a dependency that does not match the lockfile','DEPENDENCY_REJECTED',f=>f.lock('sha512-'+'A'.repeat(86)+'==')]
]) test(`setup refuses ${name} and keeps the installed copy`,t=>{
  const f=fixture(t);
  f.installOld();
  spoil(f);
  const {status,output}=f.run('install');
  assert.equal(status,1);
  assert.deepEqual(output,{stage:'stopped',code});
  assert.deepEqual(readdirSync(f.base),['app']);
  assert.equal(readFileSync(join(f.app,'old'),'utf8'),'old copy');
});

test('a run after an interrupted replacement restores the previous copy first',t=>{
  const f=fixture(t);
  f.installOld();
  renameSync(f.app,join(f.base,'app.old'));
  f.lock('sha512-'+'A'.repeat(86)+'==');
  assert.equal(f.run('install').status,1);
  assert.deepEqual(readdirSync(f.base),['app']);
  assert.equal(readFileSync(join(f.app,'old'),'utf8'),'old copy');
});
