import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess,{spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {askPassword,dialogScript,runScript} from '../src/dialogs.js';
import {keychainPassword} from '../src/keychain.js';

const passwords=['plain','  two  spaces ','"double" and \'single\'','back\\slash \\n $HOME `id` %s','비밀번호 é 🙂','한'.repeat(256)];

function temporary(t) {
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'mail-password-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return directory;
}

function interceptCommands(t,run) {
  const execFile=childProcess.execFile;
  childProcess.execFile=(command,args,...rest)=>run(execFile,command,args,...rest);
  syncBuiltinESMExports();
  t.after(()=>{
    childProcess.execFile=execFile;
    syncBuiltinESMExports();
  });
}

test('Keychain keeps every password exactly, replaces it and forgets it',async t=>{
  const file=join(temporary(t),'synthetic "login".keychain-db');
  const security=(...args)=>assert.equal(spawnSync('/usr/bin/security',args).status,0);
  security('create-keychain','-p','synthetic',file);
  const commands=[];
  interceptCommands(t,(execFile,command,args,...rest)=>{
    commands.push([command,...args].join(' '));
    return execFile(command,args,...rest);
  });
  const keychain=keychainPassword(file);
  assert.equal(await keychain.read(),null);
  for(const password of passwords) {
    await keychain.save(password);
    assert.equal(await keychain.read(),password);
  }
  await keychain.remove();
  assert.equal(await keychain.read(),null);
  await keychain.remove();
  assert.ok(commands.length>passwords.length);
  for(const password of passwords) {
    for(const text of [password,Buffer.from(password).toString('base64')]) assert.equal(commands.join('\n').includes(text),false);
  }
});

test('a password that Keychain did not keep is reported',async t=>{
  const keychain=keychainPassword(join(temporary(t),'missing.keychain-db'));
  await assert.rejects(keychain.save('synthetic'),{code:'KEYCHAIN_UNAVAILABLE'});
});

test('dialog answers come back exactly and failures have fixed codes',async()=>{
  for(const answer of [...passwords,'line\nbreak\n','']) {
    assert.equal(await runScript('"'+answer.replace(/[\\"]/g,'\\$&')+'"'),answer);
  }
  await assert.rejects(runScript('error "User canceled." number -128'),{code:'USER_CANCELLED'});
  await assert.rejects(runScript('error "synthetic" number -1713'),{code:'DIALOG_UNAVAILABLE'});
  const closing=new AbortController();
  const waiting=assert.rejects(runScript('delay 60',closing.signal),{code:'DIALOG_UNAVAILABLE'});
  closing.abort();
  await waiting;
});

test('the password entry allows 256 characters of any script',async t=>{
  const answer=join(temporary(t),'answer');
  const commands=[];
  interceptCommands(t,(execFile,command,args,...rest)=>{
    commands.push([command,...args].join(' '));
    return execFile('/bin/cat',[answer],...rest);
  });
  for(const [password,accepted] of [...passwords,'🙂'.repeat(256)].map(text=>[text,true]).concat(
    [['',false],['🙂'.repeat(257),false],['two\nlines',false]])) {
    writeFileSync(answer,password+'\n');
    const entry=askPassword({username:'test@example.invalid'});
    if(accepted) assert.equal(await entry,password);
    else await assert.rejects(entry,{code:'PASSWORD_REJECTED'});
  }
  assert.equal(new Set(commands).size,1);
  assert.equal(commands[0],'/usr/bin/osascript -');
});

test('dialog text cannot change the script',t=>{
  const compiled=join(temporary(t),'dialog.scpt');
  const message='a "quoted" \\ name\n" & (do shell script "id") & "';
  const input=dialogScript({message,answer:message,hidden:true,buttons:['저장','저장 안 함']});
  assert.equal(input.split('\n').length,2);
  const result=spawnSync('/usr/bin/osacompile',['-o',compiled,'-'],{input,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const literal=input.match(/default answer ("(?:[^"\\]|\\.)*") hidden answer true/)[1];
  assert.equal(spawnSync('/usr/bin/osascript',['-'],{input:literal,encoding:'utf8'}).stdout,message+'\n');
});

test('commands report fixed codes before any dialog',t=>{
  const home=temporary(t);
  const run=(script,...args)=>{
    const {status,stdout,stderr}=spawnSync(process.execPath,[fileURLToPath(new URL('../src/'+script,import.meta.url)),...args],
      {encoding:'utf8',env:{HOME:home,PATH:'/usr/bin:/bin'},input:''});
    return {status,output:(stdout+stderr).trim()};
  };
  assert.deepEqual(run('employee.js'),{status:1,output:'SETUP_REQUIRED'});
  assert.deepEqual(run('setup.js','install'),{status:1,output:'{"stage":"stopped","code":"CLIENTS_REQUIRED"}'});
  for(const rejected of [['install','--clients','cursor,unknown'],['install','--clients','cursor','--since','synthetic'],
    ['install','--password','synthetic'],['erase'],[]]) {
    assert.deepEqual(run('setup.js',...rejected),{status:1,output:'{"stage":"stopped","code":"INPUT_REJECTED"}'},rejected.join(' '));
  }
});
