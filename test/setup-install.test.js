import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MailError} from '../src/mail.js';
import {checkServer,install,remove} from '../src/setup.js';

const username='test@example.invalid';
const password='synthetic "p\\ss" 비밀🙂';

function fixture(t) {
  const home=mkdtempSync(join(realpathSync(tmpdir()),'mail-setup-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const app=join(home,'.mail-mcp/app');
  mkdirSync(app,{recursive:true});
  writeFileSync(join(app,'node'),'',{mode:0o700});
  for(const name of ['codex','claude']) writeFileSync(join(home,name),'',{mode:0o700});
  const shown=[];
  const f={
    home,shown,saving:false,answers:[],saved:undefined,signIns:[],checks:[],generation:'777',accept:true,
    detection:{platform:'darwin',home,binDirs:[home]},
    ui:{
      choosePasswordSaving:async details=>{shown.push(['choice',details]);return f.saving;},
      askAddress:async()=>{shown.push(['address']);return username;},
      askPassword:async()=>{
        shown.push(['password']);
        const answer=f.answers.shift()??password;
        if(answer instanceof Error) throw answer;
        return answer;
      },
      confirmNewMailbox:async()=>{shown.push(['mailbox']);if(!f.accept) throw new MailError('USER_CANCELLED');},
      confirmRemoval:async()=>{shown.push(['removal']);if(!f.accept) throw new MailError('USER_CANCELLED');}
    },
    keychain:{
      save:async value=>{f.saved=value;},
      remove:async()=>{f.saved=undefined;}
    },
    discover:async read=>{
      const {user,pass}=await read();
      f.signIns.push(user);
      if(pass!==password) return {stage:'AUTHENTICATION',error:'AUTH_FAILED'};
      return {stage:'INBOX',uidValidity:f.generation,uidNext:3};
    },
    check:async server=>{f.checks.push(server);},
    receipt:()=>JSON.parse(readFileSync(join(home,'.mail-mcp/receipt.json'),'utf8')),
    settings:()=>['.codex/config.toml','.claude.json'].map(name=>join(home,name)).filter(existsSync).map(file=>readFileSync(file,'utf8')).join('\n'),
    install:request=>install(request,f),
    remove:()=>remove(f)
  };
  return f;
}

for(const saving of [false,true]) test(`setup connects one account and keeps the password ${saving?'only where it was saved':'nowhere'}`,async t=>{
  const f=fixture(t);
  f.saving=saving;
  const result=await f.install({clients:['codex','claude-code'],since:'2026-01-01',timeZone:'Asia/Seoul'});
  assert.deepEqual(result,{stage:'installed',clients:{codex:'registered','claude-code':'registered'},
    mailSince:'2026-01-01 00:00 (Asia/Seoul)',passwordSaved:saving});
  assert.deepEqual(f.shown.map(([name])=>name),['choice','address','password']);
  assert.deepEqual(f.shown[0][1],{clients:['codex','claude-code'],mailSince:'2026-01-01 00:00 (Asia/Seoul)'});
  assert.equal(f.saved,saving?password:undefined);
  assert.equal(f.receipt().startBoundary.utc,'2025-12-31T15:00:00.000Z');
  assert.equal(statSync(join(f.home,'.mail-mcp/receipt.json')).mode&0o777,0o600);
  const app=join(f.home,'.mail-mcp/app');
  assert.deepEqual(f.checks,[{command:join(app,'node'),
    args:['--use-system-ca','--disable-sigusr1',join(app,'src/employee.js')]}]);
  const files=readdirSync(f.home,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile())
    .map(entry=>readFileSync(join(entry.parentPath,entry.name),'utf8')).join('\n');
  const everywhere=files+JSON.stringify(result);
  for(const form of [password,JSON.stringify(password).slice(1,-1),Buffer.from(password).toString('base64')]) assert.equal(everywhere.includes(form),false);
  assert.ok(files.includes(username));
});

test('a rejected or unusable entry is asked again, and cancelling changes nothing',async t=>{
  const f=fixture(t);
  f.answers=['wrong',new MailError('PASSWORD_REJECTED')];
  await f.install({clients:['codex']});
  assert.equal(f.signIns.length,2);
  const before=[f.receipt(),f.settings()];
  f.saving=true;
  f.answers=[new MailError('USER_CANCELLED')];
  await assert.rejects(f.install({}),{code:'USER_CANCELLED'});
  assert.deepEqual([f.receipt(),f.settings()],before);
  assert.equal(f.saved,undefined);
});

test('running setup again keeps the account, scope and clients and changes the saving choice',async t=>{
  const f=fixture(t);
  f.saving=true;
  await f.install({clients:['codex'],since:'2026-01-01',timeZone:'UTC'});
  const [receipt,settings]=[f.receipt(),f.settings()];
  f.saving=false;
  f.shown.length=0;
  await f.install({});
  assert.deepEqual(f.shown.map(([name])=>name),['choice','password']);
  assert.deepEqual(f.receipt(),{...receipt,savePassword:false});
  assert.equal(f.settings(),settings);
  assert.equal(f.saved,undefined);
  await f.install({since:'all'});
  assert.equal(f.receipt().startBoundary.date,null);
});

test('setup asks before it accepts a changed mailbox generation',async t=>{
  const f=fixture(t);
  await f.install({clients:['codex']});
  f.generation='778';
  f.accept=false;
  await assert.rejects(f.install({}),{code:'USER_CANCELLED'});
  assert.equal(f.receipt().uidValidity,'777');
  f.accept=true;
  await f.install({});
  assert.equal(f.receipt().uidValidity,'778');
});

test('an interrupted setup finishes on the next run without duplicate registrations',async t=>{
  const f=fixture(t);
  await assert.rejects(install({clients:['codex','claude-code']},{...f,check:async()=>{throw Error('interrupted');}}));
  assert.equal(f.settings(),'');
  const {username:account,uidValidity}=f.receipt();
  await f.install({clients:['codex','claude-code']});
  const {registrations,...receipt}=f.receipt();
  assert.deepEqual([receipt.username,receipt.uidValidity],[account,uidValidity]);
  assert.equal(f.settings().split(registrations.codex.id).length,2);
  assert.equal(f.settings().split(registrations['claude-code'].id).length,2);
});

test('only chosen clients stay registered and an occupied name is reported',async t=>{
  const f=fixture(t);
  await assert.rejects(f.install({clients:['cursor']}),{code:'CLIENT_UNAVAILABLE'});
  await assert.rejects(f.install({}),{code:'CLIENTS_REQUIRED'});
  await assert.rejects(f.install({clients:['codex','unknown']}),{code:'INPUT_REJECTED'});
  await assert.rejects(f.install({clients:['codex'],since:'synthetic'}),{code:'INPUT_REJECTED'});
  assert.deepEqual(f.shown,[]);
  const other=JSON.stringify({theme:'dark',mcpServers:{'mail-mcp':{command:'/other'}}});
  writeFileSync(join(f.home,'.claude.json'),other);
  const result=await f.install({clients:['codex','claude-code']});
  assert.deepEqual([result.stage,result.clients],['incomplete',{codex:'registered','claude-code':'conflict'}]);
  assert.equal(readFileSync(join(f.home,'.claude.json'),'utf8'),other);
  writeFileSync(join(f.home,'.claude.json'),'{"theme":"dark"}');
  assert.deepEqual((await f.install({clients:['claude-code']})).clients,{'claude-code':'registered',codex:'removed'});
  assert.equal(readFileSync(join(f.home,'.codex/config.toml'),'utf8').includes('mail-mcp'),false);
});

test('an app that loses access never gets a changed start date',async t=>{
  const f=fixture(t);
  f.saving=true;
  await f.install({clients:['codex','claude-code'],since:'2026-01-01',timeZone:'UTC'});
  const change={clients:['codex'],since:'all'};
  const file=join(f.home,'.claude.json'),registered=readFileSync(file,'utf8');
  writeFileSync(file,registered.replace('--use-system-ca','--edited'));
  f.saved='kept';
  assert.deepEqual(await f.install(change),{stage:'incomplete',clients:{'claude-code':'conflict'}});
  assert.equal(f.receipt().startBoundary.date,'2026-01-01');
  assert.equal(f.saved,'kept');
  f.saving=false;
  assert.equal((await f.install(change)).stage,'incomplete');
  assert.equal(f.saved,undefined);
  assert.partialDeepStrictEqual(f.receipt(),{savePassword:false,startBoundary:{date:'2026-01-01'}});
  writeFileSync(file,registered);
  await assert.rejects(install(change,{...f,check:async()=>{throw Error('interrupted');}}));
  assert.equal(readFileSync(file,'utf8').includes('mail-mcp'),false);
  assert.deepEqual(Object.keys(f.receipt().registrations),['codex']);
});

test('an update replaces a registration whose start command changed',async t=>{
  const f=fixture(t);
  await f.install({clients:['claude-code']});
  const file=join(f.home,'.claude.json'),receiptFile=join(f.home,'.mail-mcp/receipt.json');
  for(const path of [file,receiptFile]) writeFileSync(path,readFileSync(path,'utf8').replace('--disable-sigusr1','--older-flag'));
  assert.equal((await f.install({})).clients['claude-code'],'registered');
  assert.equal(readFileSync(file,'utf8').includes('--older-flag'),false);
});

test('remove deletes everything setup added and nothing else',async t=>{
  const f=fixture(t);
  writeFileSync(join(f.home,'.claude.json'),'{"theme":"dark"}');
  f.saving=true;
  await f.install({clients:['codex','claude-code']});
  f.accept=false;
  await assert.rejects(f.remove(),{code:'USER_CANCELLED'});
  assert.equal(f.saved,password);
  f.accept=true;
  assert.deepEqual(await f.remove(),{stage:'removed'});
  assert.equal(f.saved,undefined);
  assert.deepEqual(readdirSync(join(f.home,'.mail-mcp')),[]);
  assert.deepEqual(JSON.parse(readFileSync(join(f.home,'.claude.json'),'utf8')),{theme:'dark',mcpServers:{}});
  assert.equal(f.settings().includes('mail-mcp'),false);

  writeFileSync(join(f.home,'.mail-mcp/receipt.json.new'),username);
  assert.deepEqual(await f.remove(),{stage:'removed'});
  assert.deepEqual(readdirSync(join(f.home,'.mail-mcp')),[]);
});

test('remove keeps the receipt until a changed registration can be removed',async t=>{
  const f=fixture(t);
  f.saving=true;
  await f.install({clients:['codex','claude-code']});
  const file=join(f.home,'.claude.json'),original=readFileSync(file,'utf8');
  const withoutId=JSON.parse(original);
  delete withoutId.mcpServers['mail-mcp'].env;
  for(const edited of [original.replace('--use-system-ca','--edited'),JSON.stringify(withoutId)]) {
    writeFileSync(file,edited);
    assert.deepEqual(await f.remove(),{stage:'incomplete',clients:['claude-code']});
    assert.equal(readFileSync(file,'utf8'),edited);
  }
  assert.equal(f.saved,undefined);
  assert.deepEqual(Object.keys(f.receipt().registrations),['claude-code']);
  writeFileSync(file,original);
  assert.deepEqual(await f.remove(),{stage:'removed'});
});

test('remove keeps an unrelated entry that only mentions the installed copy',async t=>{
  const f=fixture(t);
  const command=JSON.stringify(join(f.home,'.mail-mcp/app/node')),table='[mcp_servers.mail-mcp]\ncommand = "/other"';
  for(const [client,name,other] of [
    ['claude-code','.claude.json',`{"note":${command},"mcpServers":{"mail-mcp":{"command":"/other"}}}`],
    ['codex','.codex/config.toml',`note = ${command}\n${table}\n`],
    ['codex','.codex/config.toml',`${table} # ${command}\n`],
    ['codex','.codex/config.toml',`${table}\n[mcp_servers.mail-mcp.env]\ncommand = ${command}\n`],
    ['codex','.codex/config.toml',`${table}\n[projects."/work"]\ncommand = ${command}\n`]
  ]) {
    const file=join(f.home,name);
    rmSync(file,{force:true});
    mkdirSync(join(f.home,'.mail-mcp/app'),{recursive:true});
    writeFileSync(join(f.home,'.mail-mcp/app/node'),'',{mode:0o700});
    await f.install({clients:[client]});
    writeFileSync(file,other);
    assert.deepEqual(await f.remove(),{stage:'removed'},other);
    assert.equal(readFileSync(file,'utf8'),other);
  }
});

test('remove keeps a Codex entry that still starts the installed copy',async t=>{
  const f=fixture(t);
  await f.install({clients:['codex']});
  const file=join(f.home,'.codex/config.toml'),withoutId=readFileSync(file,'utf8').replace(/^env.*\n/m,'');
  const command=join(f.home,'.mail-mcp/app/node');
  for(const edited of [withoutId,withoutId.replace('app/node','app/\\u006eode'),
    withoutId.replace(JSON.stringify(command),`'${command}'`)]) {
    writeFileSync(file,edited);
    assert.deepEqual(await f.remove(),{stage:'incomplete',clients:['codex']},edited);
    assert.equal(readFileSync(file,'utf8'),edited);
  }
});

test('the installed server check starts the server without signing in',async t=>{
  const {home}=fixture(t);
  const log=join(home,'calls');
  const server=mode=>({command:process.execPath,args:[fileURLToPath(new URL('./fixtures/setup-server.mjs',import.meta.url)),log,mode]});
  await checkServer(server('ready'));
  assert.equal(existsSync(log),false);
  await assert.rejects(checkServer(server('missing')),{code:'CHECK_FAILED'});
  await assert.rejects(checkServer({command:join(home,'absent'),args:[]}),{code:'CHECK_FAILED'});
});
