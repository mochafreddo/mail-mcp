import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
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
  const dependency=pack('package',[['package.json','{"name":"dep","version":"1.0.0","type":"module","exports":"./index.js","scripts":{"install":"echo ran > script-ran"}}'],
    ['index.js','export default "dependency";\n']]);
  mkdirSync(home);
  mkdirSync(bin);
  mkdirSync(join(source,'src'),{recursive:true});
  for(const name of ['setup.sh','src/bootstrap.js','src/install-paths.js']) cpSync(join(project,name),join(source,name));
  writeFileSync(join(source,'src/setup.js'),`import {existsSync,readFileSync,renameSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import dep from 'dep';
export async function runSetup(action,request) {
  const base=process.env.HOME+'/.mail-mcp/';
  let locked=false;
  try {new DatabaseSync(base+'lock',{timeout:0}).exec('BEGIN EXCLUSIVE');} catch {locked=true;}
  if (action==='remove' && existsSync(base+'app')) renameSync(base+'app',base+'app.new');
  return {stage:action==='remove'?'removed':'installed',action,request,dep,locked,pid:process.pid,
    from:import.meta.dirname,old:existsSync(base+'app.old')};
}\n`);
  const dependencies={dep:'file:'+dependency},devDependencies={dev:'file:'+dependency};
  const lock=integrity=>writeFileSync(join(source,'package-lock.json'),JSON.stringify({name:'mail-mcp',version:'1.0.0',lockfileVersion:3,
    packages:{'':{name:'mail-mcp',version:'1.0.0',dependencies,devDependencies},'node_modules/dep':{version:'1.0.0',resolved:dependencies.dep,integrity,hasInstallScript:true},
      'node_modules/dev':{version:'1.0.0',resolved:dependencies.dep,integrity,dev:true}}}));
  const pin=digest=>writeFileSync(join(source,'node.sha256'),`${digest}  ${archive}\n`);
  writeFileSync(join(source,'package.json'),JSON.stringify({name:'mail-mcp',version:'1.0.0',type:'module',dependencies,devDependencies}));
  lock('sha512-'+hash('sha512',dependency,'base64'));
  pin(hash('sha256',runtime,'hex'));
  writeFileSync(join(bin,'curl'),`#!/bin/sh
echo "$@" >> '${root}/requests'
while [ "$1" != -o ]; do shift; done
cp '${runtime}' "$2"\n`,{mode:0o755});
  return {
    base,home,source,lock,pin,
    copies:()=>readdirSync(base).filter(name=>name.startsWith('app')),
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
  assert.partialDeepStrictEqual(output,{action:'install',request:{clients:['codex'],timeZone:'Asia/Seoul'},
    dep:'dependency',locked:true,from:join(f.app,'src')});
  assert.match(f.requests(),new RegExp(`https://nodejs.org/dist/${version}/${archive}`));
  assert.deepEqual(f.copies(),['app']);
  assert.deepEqual(readdirSync(join(f.app,'node_modules')).filter(name=>!name.startsWith('.')),['dep']);
  assert.equal(existsSync(join(f.app,'node_modules/dep/script-ran')),false);
  assert.deepEqual(readdirSync(f.app).sort(),['node','node_modules','package-lock.json','package.json','src']);

  f.installOld('app.old');
  const removal=f.run('remove');
  assert.partialDeepStrictEqual(removal,{status:0,output:{action:'remove',locked:true,old:false}});
  assert.equal(existsSync(f.base),false);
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
  assert.deepEqual(f.copies(),['app']);
  assert.equal(readFileSync(join(f.app,'old'),'utf8'),'old copy');
});

test('a run after an interrupted replacement restores the previous copy first',t=>{
  const f=fixture(t);
  f.installOld();
  renameSync(f.app,join(f.base,'app.old'));
  f.lock('sha512-'+'A'.repeat(86)+'==');
  assert.equal(f.run('install').status,1);
  assert.deepEqual(f.copies(),['app']);
  assert.equal(readFileSync(join(f.app,'old'),'utf8'),'old copy');
});

test('personal npm settings cannot change what gets installed',t=>{
  const f=fixture(t);
  writeFileSync(join(f.home,'.npmrc'),'dry-run=true\noffline=true\n');
  assert.equal(f.run('install').output.dep,'dependency');
});

test('a second run stops while the first one is open',t=>{
  const f=fixture(t);
  assert.equal(f.run('install').status,0);
  const first=new DatabaseSync(join(f.base,'lock'));
  first.exec('BEGIN EXCLUSIVE');
  for(const action of ['install','remove']) {
    assert.deepEqual(f.run(action).output,{stage:'stopped',code:'SETUP_RUNNING'});
    assert.deepEqual(f.copies(),['app']);
  }
  first.close();
  assert.equal(f.run('remove').status,0);
});

test('a run that opened a lock file another run has since replaced stops',t=>{
  const f=fixture(t);
  f.installOld();
  const replaceLock=`import {rmSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const exec=DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec=function(sql) {
  const file=process.env.HOME+'/.mail-mcp/lock';
  writeFileSync(file+'2','');
  rmSync(file);
  writeFileSync(file,'');
  return exec.call(this,sql);
};`;
  const {stdout}=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(replaceLock),
    join(f.source,'src/bootstrap.js'),'install'],{encoding:'utf8',env:{HOME:f.home}});
  assert.deepEqual(JSON.parse(stdout),{stage:'stopped',code:'SETUP_RUNNING'});
  assert.deepEqual(f.copies(),['app']);
});

test('removal without an installed copy installs nothing',t=>{
  const f=fixture(t);
  for(const args of [['remove'],['--','remove']]) {
    const {output}=f.run(...args);
    assert.partialDeepStrictEqual(output,{action:'remove',from:join(f.base,'app.new/src')});
    assert.equal(existsSync(f.base),false);
  }
});

test('rejected arguments change nothing',t=>{
  const f=fixture(t);
  for(const args of [[],['erase'],['install','remove'],['install','--password','synthetic']]) {
    assert.deepEqual(f.run(...args),{status:1,output:{stage:'stopped',code:'INPUT_REJECTED'},stderr:''});
  }
  assert.equal(existsSync(f.base),false);
});
