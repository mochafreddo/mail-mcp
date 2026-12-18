import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath,writeFile,readFile,mkdir,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {buildEmployee} from '../scripts/split-build.mjs';

test('employee payload contains no account configuration and rejects a missing native profile offline',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'employee-stage-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const target=join(dir,'release');
  const {files}=await buildEmployee(process.cwd(),target);
  assert.ok(!Object.keys(files).some(file=>file.endsWith('runtime-config.json')));
  const run=spawnSync(join(target,process.platform==='win32'?'node.exe':'node'),['app/src/employee.js'],{
    cwd:target,env:{},encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe','ignore']
  });
  assert.equal(run.status,1);
  assert.equal(run.stdout,'');
  assert.match(run.stderr,/^(CREDENTIAL_REJECTED|SETUP_REJECTED)\n$/);
  await assert.rejects(buildEmployee(process.cwd(),target),/NO_OVERWRITE/);
});

test('macOS Swift launcher starts the staged employee server with production permissions',{skip:process.platform!=='darwin'},async t=>{
  const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
  const dir=await mkdtemp(join(await realpath(tmpdir()),'employee-swift-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const target=join(dir,'release');
  await buildEmployee(process.cwd(),target);
  const command=join(dir,'smoke');
  const build=spawnSync('/usr/bin/swiftc',['-parse-as-library','native/macos/Runtime.swift',
    'native/macos/Enrollment.swift','test/employee-smoke.swift','-o',command],{encoding:'utf8'});
  assert.equal(build.status,0,build.stderr);
  const client=new Client({name:'smoke',version:'1'});
  try {
    await client.connect(new StdioClientTransport({command,args:[target],stderr:'inherit'}),{timeout:12000});
    assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['mail_fetch','mail_list','mail_search','mail_status']);
  } finally {await client.close();}
});

test('packaged parent activates once and refuses to reset lost state after reinstall',{
  skip:process.platform==='win32'
},async t=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),'employee-parent-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  delete process.env.MAIL_MCP_CONFIG;
  const target=join(home,'payload');
  await buildEmployee(process.cwd(),target);
  const load=name=>import(pathToFileURL(join(target,'app/src',name)));
  const {install,setupPlan,installedNotifications,maintenancePlan,maintain,digest}=await load('installation.js');
  const root=join(home,'1.0.0');
  await mkdir(root);
  const entry='launcher.mjs';
  const launcher='#!'+process.execPath+'\nimport '+JSON.stringify(new URL('./fixtures/employee-monitor.mjs',import.meta.url).href)+';\n';
  await writeFile(join(root,entry),launcher,{mode:0o700});
  await writeFile(join(home,'codex'),'',{mode:0o700});
  const release={version:'1.0.0',entry,platform:'darwin',arch:process.arch,
    files:{[entry]:createHash('sha256').update(launcher).digest('hex')}};
  const options={home,platform:'darwin',binDirs:[home]};
  const identity='a'.repeat(64);
  const run=async()=>({uidValidity:'777',binding:identity,scope:digest({date:null,timeZone:'UTC',utc:null})});
  const context={root,release,options,run};
  const plan=setupPlan(context,['codex']);
  await install(context,plan,plan.digest);
  let job=null;
  const parent={
    scheduler:{verify:async()=>true,read:async()=>job,replace:async(_,value)=>{job=value;}},
    receiver:{verify:async()=>true,send:assert.fail,lookup:assert.fail}
  };
  const enable=()=>installedNotifications(context,{action:'enable',intervalMinutes:10,destination:'test-room'},parent);
  await writeFile(join(home,'inbox.json'),JSON.stringify({uidNext:3}));
  assert.equal((await enable()).status,'ENABLED');
  const file=join(home,'Library/Application Support/MailMCP/state',identity+'.json');
  assert.equal(JSON.parse(await readFile(file,'utf8')).cursor.afterUid,2);
  await installedNotifications(context,{action:'disable'},parent);
  const keep=maintenancePlan(context,'retain');
  await maintain(context,keep,keep.digest);
  await assert.rejects(enable(),/RECOVERY_REQUIRED/);
  await install(context,plan,plan.digest);
  await rename(file,file+'.saved');
  await assert.rejects(enable(),/MIGRATION_REQUIRED/);
  assert.equal(job,null);
});
