import test from 'node:test';
import assert from 'node:assert/strict';
import {readConfig,imapOptions} from '../src/mail.js';
import {accountConfig} from '../src/accounts.js';
const env={MAIL_MCP_CONFIG:process.env.MAIL_MCP_CONFIG,MAIL_MCP_PASSWORD:'synthetic-only'};
test('administrator settings select connection; aliases, invalid hosts and insecure TLS fail closed',()=>{
 assert.equal(accountConfig('primary',env).user,'user@example.invalid');
 for(const override of [{MAIL_MCP_HOST:'bad\nhost'},{MAIL_MCP_USER:'bad\nuser'},{MAIL_MCP_PORT:'143'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'},{MAIL_MCP_PASSWORD:''}])assert.throws(()=>readConfig({...env,...override}));
 assert.throws(()=>accountConfig('other',env));
 const options=imapOptions(readConfig(env));assert.equal(options.port,993);assert.equal(options.secure,true);assert.equal(options.tls.rejectUnauthorized,true);assert.equal(options.logger,false);
});

import {readFile,writeFile,mkdtemp,rm,symlink} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {validateRuntimeConfig,readRuntimeConfig,configDigest} from '../src/typed/runtime-config.ts';
const fixture=JSON.parse(await readFile(new URL('./fixtures/runtime-config.json',import.meta.url)));
test('local midnight supports KST and rejects wrong date/timezone/instant, missing fields and secret-bearing config',()=>{
 const kst={date:'2026-01-01',timeZone:'Asia/Seoul',utc:'2025-12-31T15:00:00.000Z'};
 assert.deepEqual(validateRuntimeConfig({...fixture,startBoundary:kst}).startBoundary,kst);
 for(const bad of [{...fixture,startBoundary:{...kst,utc:'2026-01-01T00:00:00.000Z'}},{...fixture,startBoundary:{...kst,timeZone:'Invalid/Zone'}},{...fixture,startBoundary:{...kst,date:'2026-02-30'}},{...fixture,password:'synthetic-must-reject'},{...fixture,statePolicy:undefined},{...fixture,expectedUidValidity:undefined},{...fixture,statePath:'relative.json'},{...fixture,host:'bad\nhost'}])assert.throws(()=>validateRuntimeConfig(bad),{message:'CONFIG_REJECTED'});
 assert.throws(()=>readRuntimeConfig({}),{message:'CONFIG_REQUIRED'});
 assert.notEqual(configDigest(fixture),configDigest({...fixture,statePolicy:'resume-only'}));
});
test('missing, symlinked or writable config never starts a backend or creates a default state',async()=>{
 const dir=await mkdtemp(path.join(process.cwd(),'.state-transfer-'));
 try{
 const cfg={...fixture,statePath:dir+'/must-not-exist.json',statePolicy:'resume-only'},file=dir+'/runtime.json';
 await writeFile(file,JSON.stringify(cfg),{mode:0o600});assert.equal(readRuntimeConfig({MAIL_MCP_CONFIG:file}).statePath,cfg.statePath);
 await symlink(file,dir+'/symlink.json');assert.throws(()=>readRuntimeConfig({MAIL_MCP_CONFIG:dir+'/symlink.json'}));
 await writeFile(dir+'/writable.json',JSON.stringify(cfg),{mode:0o666});
 // umask may remove write bits, so explicitly set the forbidden permission.
 const {chmod}=await import('node:fs/promises');await chmod(dir+'/writable.json',0o666);assert.throws(()=>readRuntimeConfig({MAIL_MCP_CONFIG:dir+'/writable.json'}));
 for(const entry of ['src/workflow-command.js','src/backend-request.js']){
  for(const [configEnv,error] of [[{},'CONFIG_REQUIRED'],[{MAIL_MCP_CONFIG:dir+'/missing.json'},'CONFIG_REJECTED']]){
   const r=spawnSync(process.execPath,[entry],{input:'{"action":"next"}',env:{PATH:'/usr/bin:/bin',...configEnv},encoding:'utf8'});
   assert.equal(r.stdout,JSON.stringify({error})+'\n',entry);
   assert.equal(r.status,1,entry);
   assert.equal(r.stderr,'',entry);
  }
 }
 for(const action of [{action:'next'},{action:'activate'},{action:'init',uidValidity:'777',afterUid:0}]){
  const r=spawnSync(process.execPath,['src/backend-request.js'],{input:JSON.stringify(action),encoding:'utf8',env:{PATH:'/usr/bin:/bin',MAIL_MCP_CONFIG:file}});assert.equal(JSON.parse(r.stdout).error,'MIGRATION_REQUIRED');assert.notEqual(r.status,0);
 }
 assert.equal(existsSync(cfg.statePath),false);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('different backend configuration blocks at metadata inspection before any body request',async()=>{
 const {McpServer}=await import('@modelcontextprotocol/sdk/server/mcp.js');const {InMemoryTransport}=await import('@modelcontextprotocol/sdk/inMemory.js');const {backendSchemas}=await import('../src/backend-protocol.js');const {withCatchupAdapter}=await import('../src/backend-client.js');
 const server=new McpServer({name:'synthetic-mismatched-config',version:'1'});let bodies=0;
 for(const method of ['list','search','fetch'])server.registerTool('mail_'+method,{inputSchema:backendSchemas[method]},async()=>{if(method==='fetch')bodies++;return {content:[{type:'text',text:'{}'}],structuredContent:{configDigest:'wrong'}};});
 const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);
 try{await assert.rejects(withCatchupAdapter(mail=>mail.windowBody({uid:1,uidValidity:'777',window:{uidValidity:'777',afterUid:0,upperUid:1}}),()=>a),{message:'MCP_CONFIG_MISMATCH'});assert.equal(bodies,0);}finally{await server.close();}
});
