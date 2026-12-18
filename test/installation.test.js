import test from 'node:test';
import assert from 'node:assert/strict';
import {renameSync,realpathSync,mkdtempSync,writeFileSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {digest,verifyRelease,setupPlan,install,maintenancePlan,maintain} from '../src/installation.js';

function fixture(t){
  const home=mkdtempSync(join(realpathSync(tmpdir()),'mail-install-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'Library','MailMCP','1.0.0');
  mkdirSync(root,{recursive:true});
  const command=join(root,'launcher');
  writeFileSync(command,'synthetic',{mode:0o700});
  const hash=createHash('sha256').update('synthetic').digest('hex');
  const release={version:'1.0.0',platform:'darwin',arch:process.arch,entry:'launcher',files:{launcher:hash}};
  const options={home,platform:'darwin',binDirs:[home],current:'codex'};
  writeFileSync(join(home,'codex'),'',{mode:0o700});
  const calls=[];
  let scope=digest({date:null,timeZone:'UTC',utc:null});
  const run=async (server,args)=>{
    calls.push([server.command,args]);
    if(args[0]==='--setup') scope=digest(JSON.parse(Buffer.from(args[1],'base64url')));
    return {uidValidity:'777',scope,binding:'a'.repeat(64)};
  };
  return {home,command,root,release,options,run,calls};
}
test('verify every file before setup, reject unknown files and altered versions',t=>{
  const f=fixture(t);
  assert.equal(verifyRelease(f.root,f.release,f.options).command,f.command);
  assert.throws(()=>verifyRelease(f.root,{...f.release,platform:'win32'},f.options));
  writeFileSync(join(f.root,'extra'),'unknown');
  assert.throws(()=>verifyRelease(f.root,f.release,f.options));
  rmSync(join(f.root,'extra'));
  writeFileSync(f.command,'changed');
  assert.throws(()=>verifyRelease(f.root,f.release,f.options));
});
test('setup consent binds scope and clients, retry uses the original registration',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex'],{choice:'2026-01-01',timeZone:'Asia/Seoul'});
  assert.equal(plan.display,'2026-01-01 00:00 (Asia/Seoul)');
  assert.equal((await install(f,plan,null)).stage,'cancelled');
  assert.equal((await install(f,{...plan,clients:[]},plan.digest)).stage,'cancelled');
  assert.deepEqual(f.calls,[]);
  assert.equal((await install(f,plan,plan.digest)).stage,'verified');
  const file=join(f.home,'.codex/config.toml');
  const before=readFileSync(file,'utf8');
  assert.equal((await install(f,plan,plan.digest)).stage,'verified');
  assert.equal(readFileSync(file,'utf8'),before);
  assert.deepEqual(f.calls.map(([,args])=>args[0]),['--setup','mail_status','mail_status']);
});


for (const platform of ['darwin','win32']) {
  test(platform+' update consent, rollback and removal preserve other settings',async t=>{
    const f=fixture(t);
    f.options.platform=f.release.platform=platform;
    if (platform==='win32') writeFileSync(join(f.home,'codex.exe'),'',{mode:0o700});
    const plan=setupPlan(f,['codex']);
    await install(f,plan,plan.digest);
    const file=join(f.home,'.codex/config.toml');
    const before=readFileSync(file,'utf8');
    const next={...f,root:join(f.home,'Library','MailMCP','2.0.0'),release:{...f.release,version:'2.0.0',changes:'Fix'}};
    mkdirSync(next.root);
    writeFileSync(join(next.root,'launcher'),'synthetic',{mode:0o700});
    const update=maintenancePlan(f,'update',next);
    assert.equal((await maintain(f,update,'',next)).stage,'cancelled');
    assert.equal(readFileSync(file,'utf8'),before);
    let probes=0;
    const run=f.run;
    f.run=async (server,args)=>{
      if(server.command!==f.command && ++probes===2) throw Error('FAILED');
      return run(server,args);
    };
    assert.equal((await maintain(f,update,update.digest,next)).stage,'rolled-back');
    assert.equal(readFileSync(file,'utf8'),before);
    assert.equal((await maintain(f,update,update.digest,next)).stage,'updated');
    assert.ok(readFileSync(file,'utf8').includes('2.0.0'));
    const repair=maintenancePlan(next,'repair');
    assert.equal((await maintain(next,repair,repair.digest)).stage,'repaired');
    const remove=maintenancePlan(next,'remove');
    assert.equal((await maintain(next,remove,null)).stage,'cancelled');
    writeFileSync(join(next.root,'unrelated'),'keep');
    await assert.rejects(maintain(next,remove,remove.digest),/INTEGRITY/);
    assert.equal(readFileSync(join(next.root,'unrelated'),'utf8'),'keep');
    rmSync(join(next.root,'unrelated'));
    assert.deepEqual(remove.sharedFiles,[join(next.root,'launcher')]);
    assert.equal((await maintain(next,remove,remove.digest)).stage,'system-package-retained');
    assert.equal(readFileSync(join(next.root,'launcher'),'utf8'),'synthetic');
    assert.equal((await maintain(next,remove,remove.digest)).stage,'absent');
    assert.equal(readFileSync(file,'utf8'),'');
  });
}

test('retained reinstall skips enrollment and a changed scope cannot silently widen access',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex'],{choice:'2026-01-01',timeZone:'UTC'});
  await install(f,plan,plan.digest);
  const removal=maintenancePlan(f,'retain');
  await maintain(f,removal,removal.digest);
  assert.ok(!f.calls.some(([,args])=>args[0]==='--remove-credential'));
  writeFileSync(f.command,'synthetic',{mode:0o700});
  const wider=setupPlan(f,['codex']);
  await assert.rejects(install(f,wider,wider.digest),/INSTALLATION_CONFLICT/);
  await install(f,plan,plan.digest);
  assert.equal(f.calls.filter(([,args])=>args[0]==='--setup').length,1);
});

test('interruption after enrollment resumes at metadata verification',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex']);
  const run=f.run;
  await assert.rejects(install({...f,run:(server,args)=>{
    if(args[0]==='mail_status') throw Error('INTERRUPTION');
    return run(server,args);
  }},plan,plan.digest),/INTERRUPTION/);
  await assert.rejects(install({...f,run:async(_,args)=>{
    assert.equal(args[0],'--confirm-existing');
    throw Error('USER_CANCELLED');
  }},plan,plan.digest),{message:'USER_CANCELLED',lastCompleted:'integrity'});
  assert.equal((await install(f,plan,plan.digest)).stage,'verified');
  assert.equal(f.calls.filter(([,args])=>args[0]==='--setup').length,1);
});

test('an independent manifest pin must match the exact publisher bytes',async t=>{
  const f=fixture(t);
  const {trustedRelease}=await import('../src/setup.js');
  const file=join(f.home,'manifest.json');
  const release={...f.release,changes:'Initial release'};
  writeFileSync(file,JSON.stringify(release));
  const pin=digest(release);
  assert.deepEqual(trustedRelease(file,pin),release);
  writeFileSync(file,JSON.stringify({...release,entry:'other'}));
  assert.throws(()=>trustedRelease(file,pin),/UNTRUSTED_MANIFEST/);
});

test('changed account or failed repair cannot change an owned registration',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex']);
  await install(f,plan,plan.digest);
  const file=join(f.home,'.codex/config.toml');
  const before=readFileSync(file,'utf8');
  const run=async(server,args)=>({...await f.run(server,args),binding:'b'.repeat(64)});
  await assert.rejects(install({...f,run},plan,plan.digest),/CHECK_FAILED/);
  const repair=maintenancePlan(f,'repair');
  for(const code of ['USER_CANCELLED','AUTH_FAILED','INTERRUPTED']){
    await assert.rejects(maintain({...f,run:async()=>{throw Error(code);}},repair,repair.digest),{message:code});
    assert.equal(readFileSync(file,'utf8'),before);
  }
  assert.equal((await maintain(f,repair,repair.digest)).stage,'repaired');
  assert.equal(readFileSync(file,'utf8'),before);
});

test('removing a partial installation leaves a conflicting manual server intact',async t=>{
  const f=fixture(t);
  writeFileSync(join(f.home,'claude'),'',{mode:0o700});
  const file=join(f.home,'.claude.json');
  const manual='{"mcpServers":{"mail-mcp":{"command":"manual"}}}';
  writeFileSync(file,manual);
  const plan=setupPlan(f,['claude-code']);
  assert.equal((await install(f,plan,plan.digest)).status,'conflict');
  const remove=maintenancePlan(f,'remove');
  assert.deepEqual(remove.clients,[]);
  assert.equal(remove.skipped[0].client,'claude-code');
  await maintain(f,remove,remove.digest);
  assert.equal(readFileSync(file,'utf8'),manual);
});

test('retain followed by full removal deletes the dedicated credential exactly once',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex']);
  await install(f,plan,plan.digest);
  const keep=maintenancePlan(f,'retain');
  await maintain(f,keep,keep.digest);
  const remove=maintenancePlan(f,'remove');
  assert.equal(remove.credential,'remove-dedicated');
  await maintain(f,remove,remove.digest);
  assert.equal(maintenancePlan(f,'remove').stage,'absent');
  assert.equal(f.calls.filter(([,args])=>args[0]==='--remove-credential').length,1);
});

test('updates reject altered payloads and respect missing apps and removed settings',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex']);
  await install(f,plan,plan.digest);
  const file=join(f.home,'.codex/config.toml');
  const before=readFileSync(file,'utf8');
  const next={...f,root:join(f.home,'Library','MailMCP','2.0.0'),release:{...f.release,version:'2.0.0',changes:'fix'}};
  mkdirSync(next.root);
  const binary=join(next.root,'launcher');
  writeFileSync(binary,'synthetic',{mode:0o700});
  const update=maintenancePlan(f,'update',next);
  writeFileSync(binary,'tampered');
  await assert.rejects(maintain(f,update,update.digest,next),/INTEGRITY_REJECTED/);
  writeFileSync(binary,'synthetic',{mode:0o700});
  rmSync(join(f.home,'codex'));
  await assert.rejects(maintain(f,update,update.digest,next),/CLIENT_UNAVAILABLE/);
  assert.equal(readFileSync(file,'utf8'),before);
  writeFileSync(join(f.home,'codex'),'',{mode:0o700});
  writeFileSync(file,'');
  const changed=maintenancePlan(f,'update',next);
  assert.deepEqual(changed.clients,[]);
  assert.equal((await maintain(f,changed,changed.digest,next)).stage,'updated');
  assert.equal(readFileSync(file,'utf8'),'');
});

test('native consent and safe failure codes cross the launcher boundary',async t=>{
  const {invoke}=await import('../src/installation.js');
  const f=fixture(t);
  writeFileSync(f.command,`#!/bin/sh
case "$1" in
  --setup) echo ALREADY_CONFIGURED >&2; exit 1 ;;
  --confirm-existing) printf 'USER_CANCELLED\\r\\n' >&2; exit 1 ;;
  --repair) echo AUTH_FAILED >&2; echo DISCOVERY_FAILED >&2; exit 1 ;;
  *) echo synthetic-private-output >&2; exit 1 ;;
esac
`);
  const server={command:f.command};
  await assert.rejects(invoke(server,['--setup','scope']),{message:'USER_CANCELLED'});
  await assert.rejects(invoke(server,['--repair']),{message:'AUTH_FAILED'});
  await assert.rejects(invoke(server,['--remove-credential']),{message:'LAUNCHER_FAILED'});
});

for (const client of ['codex','claude-code']) {
  test(client+' retry after interrupted switch keeps the same owned registration',async t=>{
    const f=fixture(t);
    writeFileSync(join(f.home,'claude'),'',{mode:0o700});
    const plan=setupPlan(f,[client]);
    await install(f,plan,plan.digest);
    const next={...f,root:join(f.home,'Library','MailMCP','2.0.0'),release:{...f.release,version:'2.0.0',changes:'fix'}};
    mkdirSync(next.root);
    writeFileSync(join(next.root,'launcher'),'synthetic',{mode:0o700});
    const update=maintenancePlan(f,'update',next);
    const {DatabaseSync}=await import('node:sqlite');
    const db=new DatabaseSync(join(f.home,'.mail-mcp','installation.sqlite'));
    try {
      db.prepare("UPDATE installation SET value=json_set(value,'$.updating',?)").run(update.target);
    } finally {db.close();}
    const file=join(f.home,client==='codex'?'.codex/config.toml':'.claude.json');
    const before=readFileSync(file,'utf8');
    const switched=before.replace(f.root,next.root);
    const journal=file+'.mail-mcp';
    mkdirSync(journal,{mode:0o700});
    const hash=createHash('sha256').update(before).digest('hex');
    writeFileSync(join(journal,update.registrations[client]+'.'+hash),switched);
    renameSync(file,join(journal,'original'));
    assert.throws(()=>maintenancePlan(f,'remove'),/RECOVERY_REQUIRED/);
    assert.equal((await maintain(f,update,update.digest,next)).stage,'updated');
    assert.equal(readFileSync(file,'utf8'),switched);
  });
}

test('full removal validates and deletes only the retained account history',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex']);
  await install(f,plan,plan.digest);
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(join(f.home,'.mail-mcp','installation.sqlite'));
  try {
    db.prepare("UPDATE installation SET value=json_set(value,'$.retained',json('true'))").run();
  } finally {db.close();}
  const dir=join(f.home,'Library/Application Support/MailMCP/state');
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'a'.repeat(64)+'.json');
  const other=join(dir,'b'.repeat(64)+'.json');
  writeFileSync(other,'unrelated');
  writeFileSync(file,'unrecognized');
  assert.throws(()=>maintenancePlan(f,'remove'),/STATE_REJECTED/);
  const history=JSON.stringify({version:2,account:'primary',mailbox:'INBOX',startBoundary:plan.startBoundary,
    cursor:{uidValidity:'777',afterUid:1,upperUid:1},pending:null,delivered:[],accepted:[]});
  writeFileSync(file,history);
  const keep=maintenancePlan(f,'retain');
  await maintain(f,keep,keep.digest);
  assert.equal(readFileSync(file,'utf8'),history);
  const remove=maintenancePlan(f,'remove');
  writeFileSync(file+'.lock','');
  await assert.rejects(maintain(f,remove,remove.digest),/MONITOR_RUNNING/);
  assert.ok(!f.calls.some(([,args])=>args[0]==='--remove-credential'));
  rmSync(file+'.lock');
  await maintain(f,remove,remove.digest);
  assert.throws(()=>readFileSync(file),{code:'ENOENT'});
  assert.equal(readFileSync(other,'utf8'),'unrelated');
});

test('relative dates stay fixed after retention and added Codex projects stay intact',async t=>{
  const f=fixture(t);
  const preview=now=>setupPlan(f,['codex'],{choice:'three-months',timeZone:'Asia/Seoul',now:new Date(now)});
  const plan=preview('2026-01-01');
  await install(f,plan,plan.digest);
  const file=join(f.home,'.codex/config.toml');
  const owned=readFileSync(file,'utf8');
  writeFileSync(file,owned+'enabled = true\n');
  assert.throws(()=>maintenancePlan(f,'remove'),/REGISTRATION_CONFLICT/);
  const project='[projects."/tmp/project"]\ntrust_level = "trusted"\n';
  writeFileSync(file,owned+project);
  const keep=maintenancePlan(f,'retain');
  await maintain(f,keep,keep.digest);
  assert.equal(readFileSync(file,'utf8'),project);
  assert.deepEqual(preview('2026-02-01').startBoundary,plan.startBoundary);
  await install(f,plan,plan.digest);
  mkdirSync(file+'.mail-mcp',{mode:0o700});
  const remove=maintenancePlan(f,'remove');
  await maintain(f,remove,remove.digest);
  assert.equal(readFileSync(file,'utf8'),project);
});

test('Codex recovery verifies ownership before deleting a credential and keeps adjacent tables separate',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex']);
  await install(f,plan,plan.digest);
  const file=join(f.home,'.codex/config.toml');
  const owned=readFileSync(file,'utf8');
  mkdirSync(file+'.mail-mcp',{mode:0o700});
  writeFileSync(file,owned.replace('mcp_servers.mail-mcp','mcp_servers.renamed'));
  const remove=maintenancePlan(f,'remove');
  await assert.rejects(maintain(f,remove,remove.digest),/REGISTRATION_CONFLICT/);
  assert.ok(!f.calls.some(([,args])=>args[0]==='--remove-credential'));
  const suffix='[projects."/tmp/demo"]\ntrust_level = "trusted"\n';
  writeFileSync(file,'# comment'+owned+suffix);
  const retry=maintenancePlan(f,'remove');
  await maintain(f,retry,retry.digest);
  assert.equal(readFileSync(file,'utf8'),'# comment\n'+suffix);
});

for (const client of ['codex','claude-code']) {
  const codex=client==='codex';
  const settings=home=>join(home,codex?'.codex/config.toml':'.claude.json');

  test(client+' preserves one owned registration through recovery, update, reinstall and removal',async t=>{
    const f=fixture(t);
    writeFileSync(join(f.home,'claude'),'',{mode:0o700});
    if (codex) mkdirSync(join(f.home,'.codex'));
    const file=settings(f.home);
    const original=codex?'model = "keep"\n[mcp_servers.other]\ncommand = "keep"\n':
      '{"theme":"keep","mcpServers":{"other":{"command":"keep"}}}';
    function checkUnregistered() {
      const text=readFileSync(file,'utf8');
      if (codex) assert.equal(text,original);
      else assert.deepEqual(JSON.parse(text),JSON.parse(original));
    }
    writeFileSync(file,original);
    const plan=setupPlan(f,[client]);
    await assert.rejects(install({...f,run:(server,args)=>{
      if (args[0]==='mail_status') throw Error('INTERRUPTED');
      return f.run(server,args);
    }},plan,plan.digest),/INTERRUPTED/);
    const id=maintenancePlan(f,'remove').registrations[client];
    checkUnregistered();
    assert.equal((await install(f,plan,plan.digest)).stage,'verified');
    function check(active,id) {
      const removal=maintenancePlan(active,'remove');
      assert.deepEqual(removal.clients,[client]);
      assert.equal(removal.registrations[client],id);
      const text=readFileSync(file,'utf8');
      assert.equal(text.split(id).length-1,1);
      assert.ok(text.includes(join(active.root,'launcher')));
      if (codex) assert.ok(text.startsWith(original));
      else {
        const config=JSON.parse(text);
        assert.equal(config.theme,'keep');
        assert.deepEqual(config.mcpServers.other,{command:'keep'});
      }
    }
    check(f,id);
    const next={...f,root:join(f.home,'Library','MailMCP','2.0.0'),release:{...f.release,version:'2.0.0',changes:'Fix'}};
    mkdirSync(next.root);
    writeFileSync(join(next.root,'launcher'),'synthetic',{mode:0o700});
    const update=maintenancePlan(f,'update',next);
    let probes=0;
    const interrupted={...f,run:(server,args)=>{
      if (server.command!==f.command && ++probes===2) throw Error('INTERRUPTED');
      return f.run(server,args);
    }};
    assert.equal((await maintain(interrupted,update,update.digest,next)).stage,'rolled-back');
    check(f,id);
    assert.equal((await maintain(f,update,update.digest,next)).stage,'updated');
    check(next,id);
    const retain=maintenancePlan(next,'retain');
    assert.equal((await maintain(next,retain,retain.digest)).stage,'system-package-retained');
    checkUnregistered();
    assert.ok(!f.calls.some(([,args])=>args[0]==='--remove-credential'));
    const reinstall=setupPlan(next,[client]);
    assert.equal((await install(next,reinstall,reinstall.digest)).stage,'verified');
    const newId=maintenancePlan(next,'remove').registrations[client];
    check(next,newId);
    assert.equal((await install(next,reinstall,reinstall.digest)).stage,'verified');
    check(next,newId);
    const remove=maintenancePlan(next,'remove');
    assert.equal((await maintain(next,remove,remove.digest)).stage,'system-package-retained');
    assert.equal((await maintain(next,remove,remove.digest)).stage,'absent');
    assert.equal(f.calls.filter(([,args])=>args[0]==='--setup').length,1);
    assert.equal(f.calls.filter(([,args])=>args[0]==='--remove-credential').length,1);
    checkUnregistered();
  });

  test(client+' keeps the credential when an alias appears after removal preview',async t=>{
    const f=fixture(t);
    writeFileSync(join(f.home,'claude'),'',{mode:0o700});
    const plan=setupPlan(f,[client]);
    assert.equal((await install(f,plan,plan.digest)).stage,'verified');
    const remove=maintenancePlan(f,'remove');
    const file=settings(f.home);
    const original=readFileSync(file,'utf8');
    let duplicate;
    if (codex) duplicate=original+original.replace('servers.mail-mcp','servers.alias');
    else {
      const config=JSON.parse(original);
      config.mcpServers.alias=config.mcpServers['mail-mcp'];
      duplicate=JSON.stringify(config);
    }
    writeFileSync(file,duplicate);
    await assert.rejects(maintain(f,remove,remove.digest),/REGISTRATION_CONFLICT/);
    assert.equal(readFileSync(file,'utf8'),duplicate);
    assert.deepEqual(maintenancePlan(f,'repair').registrations,remove.registrations);
    assert.ok(!f.calls.some(([,args])=>args[0]==='--remove-credential'));
  });

  test(client+' refuses to duplicate a renamed registration or forget its owner',async t=>{
    const f=fixture(t);
    writeFileSync(join(f.home,'claude'),'',{mode:0o700});
    const plan=setupPlan(f,[client]);
    assert.equal((await install(f,plan,plan.digest)).stage,'verified');
    const file=settings(f.home);
    const id=maintenancePlan(f,'remove').registrations[client];
    const original=readFileSync(file,'utf8');
    const renamed=original.replace(codex?'mcp_servers.mail-mcp':'"mail-mcp"',codex?'mcp_servers.renamed':'"renamed"');
    assert.notEqual(renamed,original);
    writeFileSync(file,renamed);
    const retry=await install(f,plan,plan.digest);
    const afterRetry=readFileSync(file,'utf8');
    let removal;
    try {
      const remove=maintenancePlan(f,'remove');
      removal=(await maintain(f,remove,remove.digest)).stage;
    } catch (error) {
      removal=error.message;
    }
    assert.deepEqual({
      stage:retry.stage,copies:afterRetry.split(id).length-1,removal,
      deleted:f.calls.some(([,args])=>args[0]==='--remove-credential'),
      owner:maintenancePlan(f,'repair').registrations?.[client]===id
    },{stage:'registration',copies:1,removal:'REGISTRATION_CONFLICT',deleted:false,owner:true});
    assert.equal(afterRetry,renamed);
    assert.equal(readFileSync(file,'utf8'),renamed);
  });
}

test('removal skips a manual Codex server with commented arguments',async t=>{
  const f=fixture(t);
  mkdirSync(join(f.home,'.codex'));
  const file=join(f.home,'.codex/config.toml');
  const manual='[mcp_servers.mail-mcp]\ncommand = "manual"\nargs = ["--flag"] # keep\n';
  writeFileSync(file,manual);
  const plan=setupPlan(f,['codex']);
  assert.equal((await install(f,plan,plan.digest)).status,'conflict');
  const remove=maintenancePlan(f,'remove');
  assert.deepEqual(remove.skipped,[{client:'codex',status:'conflict'}]);
  assert.equal((await maintain(f,remove,remove.digest)).stage,'system-package-retained');
  assert.equal(readFileSync(file,'utf8'),manual);
});

test('Codex removal stops on a multiline alias after a manual server',async t=>{
  const f=fixture(t);
  const plan=setupPlan(f,['codex']);
  await install(f,plan,plan.digest);
  const file=join(f.home,'.codex/config.toml');
  const id=maintenancePlan(f,'remove').registrations.codex;
  const manual='[mcp_servers.mail-mcp]\ncommand = "manual"\nargs = ["#flag"] # keep\n';
  const alias='[mcp_servers.alias]\ncommand = '+JSON.stringify(f.command)+'\n[mcp_servers.alias.env]\n'+
    'MAIL_MCP_REGISTRATION = """'+id.slice(0,8)+'\\\n  '+id.slice(8)+'"""\n';
  writeFileSync(file,manual);
  assert.deepEqual(maintenancePlan(f,'remove').skipped,[{client:'codex',status:'conflict'}]);
  writeFileSync(file,manual+alias);
  await assert.rejects(async()=>{
    const remove=maintenancePlan(f,'remove');
    await maintain(f,remove,remove.digest);
  },/REGISTRATION_CONFLICT/);
  assert.ok(!f.calls.some(([,args])=>args[0]==='--remove-credential'));
  assert.equal(maintenancePlan(f,'repair').registrations.codex,id);
  assert.equal(readFileSync(file,'utf8'),manual+alias);
});
