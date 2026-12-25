import {validateRuntimeConfig} from '../src/typed/runtime-config.ts';
import { mkdir,rename,copyFile,readFile,writeFile,readdir,lstat,realpath,chmod,open,rm } from 'node:fs/promises';
import { constants,existsSync,readFileSync,realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const SPLIT_VERSION='0.6.0';
export const BACKEND_FILES=['backend-index.js','backend-server.js','backend-protocol.js','mail-protocol.js','inbox-connection.js','catchup-read.js','mail.js','diagnostic-status.js','accounts.js'];
BACKEND_FILES.push(...BACKEND_FILES.filter(n=>!n.endsWith('index.js')).map(n=>'typed/'+n.replace(/\.js$/,'.ts')),'typed/external-errors.ts','typed/html-to-text.d.ts','typed/message-limits.ts','typed/runtime-config.ts','typed/state-contract.ts');
export const WORKFLOW_FILES=['backend-client.js','backend-request.js','workflow-command.js','backend-protocol.js','mail-protocol.js','mailbox-workflow.js','typed/mailbox-workflow.ts','typed/atomic-store.ts'];
WORKFLOW_FILES.push('typed/backend-client.ts','typed/backend-protocol.ts','typed/mail-protocol.ts','typed/external-errors.ts','typed/message-limits.ts','typed/runtime-config.ts','typed/state-contract.ts','typed/notification-automation.ts');
const sha=b=>createHash('sha256').update(b).digest('hex');
async function copyTree(source,target){const s=await lstat(source);if(s.isSymbolicLink())throw Error('BUILD_SYMLINK_REJECTED');if(s.isDirectory()){await mkdir(target,{recursive:true});for(const n of await readdir(source))if(n!=='.bin')await copyTree(source+'/'+n,target+'/'+n);}else if(s.isFile()){await mkdir(path.dirname(target),{recursive:true});await copyFile(source,target);}else throw Error('BUILD_FILE_REJECTED');}
export async function fingerprints(root){const files={};async function scan(dir){for(const n of (await readdir(dir)).sort()){const f=dir+'/'+n,s=await lstat(f);if(s.isSymbolicLink())throw Error('BUILD_SYMLINK_REJECTED');if(s.isDirectory())await scan(f);else files[path.relative(root,f)]=sha(await readFile(f));}}await scan(root);return files;}
function installedClosure(project,names){const found=new Set();const manifest=k=>JSON.parse(readFileSync(project+'/'+k+'/package.json','utf8'));
 function resolve(owner,name){let p=owner;while(p){const k=p+'/node_modules/'+name;if(existsSync(project+'/'+k+'/package.json'))return k;const i=p.lastIndexOf('/node_modules/');p=i<0?'':p.slice(0,i);}const k='node_modules/'+name;if(existsSync(project+'/'+k+'/package.json'))return k;throw Error('DEPENDENCY_MISSING');}
 function visit(key){if(found.has(key))return;const p=manifest(key);found.add(key);for(const n of Object.keys(p.dependencies||{}))visit(resolve(key,n));for(const n of Object.keys(p.optionalDependencies||{})){try{visit(resolve(key,n));}catch(e){if(e.message!=='DEPENDENCY_MISSING')throw e;}}}
 for(const n of names)visit(resolve('',n));
 return [...found].sort();}
function assertLockedProduction(project,packages){
 // pnpm run prepends node_modules/.bin; a dependency's bin must not stand in for pnpm.
 // The child runs in project, so a relative entry would resolve there: keep absolute entries outside the project only.
 const root=realpathSync(project);const inside=d=>{try{const r=realpathSync(d);return r===root||r.startsWith(root+path.sep);}catch{return false;}};
 const PATH=(process.env.PATH||'').split(path.delimiter).filter(d=>path.isAbsolute(d)&&!inside(d)).join(path.delimiter);
 const listed=spawnSync('pnpm',['ls','--prod','--depth','Infinity','--parseable'],{cwd:project,encoding:'utf8',env:{...process.env,PATH}});if(listed.status!==0)throw Error('LOCK_LIST_FAILED');
 const production=new Set(listed.stdout.split('\n').map(l=>path.relative(project,l)));for(const k of packages)if(!production.has(k))throw Error('DEV_PACKAGE_REJECTED');
 return packages;}
async function assertSourceClosure(root,files){
 const sourceRoot=path.resolve(root);
 const declared=new Set(files.map(n=>path.resolve(sourceRoot,n)));
 if(files.includes('support.js'))declared.add(path.resolve(sourceRoot,'../package.json'));
 const checkedDirectories=new Set();
 for(const name of files){
  let directory=sourceRoot;
  for(const part of ['.',...name.split('/').slice(0,-1)]){
   directory=path.join(directory,part);
   if(checkedDirectories.has(directory))continue;
   const stat=await lstat(directory);
   if(stat.isSymbolicLink())throw Error('BUILD_SYMLINK_REJECTED');
   if(!stat.isDirectory())throw Error('BUILD_FILE_REJECTED');
   checkedDirectories.add(directory);
  }
  const file=path.resolve(sourceRoot,name);
  const stat=await lstat(file);
  if(stat.isSymbolicLink())throw Error('BUILD_SYMLINK_REJECTED');
  if(!stat.isFile())throw Error('BUILD_FILE_REJECTED');
  const input=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   if(!(await input.stat()).isFile())throw Error('BUILD_FILE_REJECTED');
   const source=await input.readFile('utf8');
   for(const [,specifier] of source.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)['"](\.[^'"]+)['"]/g)){
    if(!declared.has(path.resolve(path.dirname(file),specifier)))throw Error('SOURCE_CLOSURE_REJECTED');
   }
  }finally{await input.close();}
 }
}
async function withBuildOutput(target,build){
 const parent=path.dirname(target);
 await mkdir(parent,{recursive:true});
 // The native stage check uses the canonical path, including on macOS /var and /tmp.
 const output=path.join(await realpath(parent),path.basename(target));
 try{await mkdir(output);}catch(error){
  if(error.code==='EEXIST')throw Error('NO_OVERWRITE');
  throw error;
 }
 const owner=await lstat(output);
 if(!owner.isDirectory())throw Error('BUILD_OUTPUT_CHANGED');
 try{
  return await build(output);
 }catch(error){
  try{
   const current=await lstat(output).catch(checkError=>{
    if(checkError.code!=='ENOENT')throw checkError;
   });
   if(current){
    if(!current.isDirectory()||current.dev!==owner.dev||current.ino!==owner.ino||current.birthtimeMs!==owner.birthtimeMs)throw Error('BUILD_OUTPUT_CHANGED');
    await rm(output,{recursive:true});
   }
  }catch(cleanupError){
   throw new AggregateError([error,cleanupError],`BUILD_CLEANUP_FAILED: ${error.message}`);
  }
  throw error;
 }
}
async function payload(project,target,files,names,sourceProject=project){
 const packages=assertLockedProduction(project,installedClosure(project,names));
 await assertSourceClosure(sourceProject+'/src',files);
 for(const n of files)await copyTree(sourceProject+'/src/'+n,target+'/src/'+n);
 const declared=JSON.parse(await readFile(project+'/package.json','utf8')).dependencies;const deps={};for(const n of names)deps[n]=declared[n];
 await writeFile(target+'/package.json',JSON.stringify({name:'mail-fixed-split',version:SPLIT_VERSION,private:true,type:'module',dependencies:deps},null,2)+'\n');
 for(const k of packages)await copyTree(project+'/'+k,target+'/'+k);
 await copyFile(await realpath(process.execPath),target+'/node');await chmod(target+'/node',0o500);
 await assertSourceClosure(target+'/src',files);
}
export async function buildEmployee(project,target){
 const files=[...BACKEND_FILES.filter(n=>n!=='backend-index.js'),
  'typed/employee-notifications.ts',...WORKFLOW_FILES.filter(n=>n.endsWith('.ts')&&!BACKEND_FILES.includes(n)),
  'employee.js','employee-channel.js','employee-session.js','typed/discover-inbox.ts',
  'receipt-boundary.js','client-registration.js','support.js','setup.js','installation.js'];
 return withBuildOutput(target,async output=>{
  await payload(project,output+'/app',files,['@modelcontextprotocol/sdk','zod','imapflow','html-to-text']);
  await rename(output+'/app/node',output+(process.platform==='win32'?'/node.exe':'/node'));
  return {files:await fingerprints(output)};
 });
}
async function writeBackend(project,target){
 const config=validateRuntimeConfig(JSON.parse(await readFile(process.env.MAIL_MCP_BUILD_CONFIG || project+'/config/example.json','utf8')));
 await payload(project,target+'/payload',BACKEND_FILES,['@modelcontextprotocol/sdk','zod','imapflow','html-to-text']);
 await writeFile(target+'/payload/runtime-config.json',JSON.stringify(config,null,2)+'\n');
 const files=await fingerprints(target+'/payload');const indexed=Object.fromEntries(Object.entries(files).map(([k,v])=>['payload/'+k,v]));
 const manifest=JSON.stringify({version:SPLIT_VERSION,files:indexed},null,2)+'\n';await writeFile(target+'/manifest.json',manifest);
 const source=await readFile(project+'/native/FixedBackendBridge.swift','utf8');
 let configured=source;
 const values={__INSTALL_ROOT__:config.installRoot,__STAGE_ROOT__:target,__MANIFEST_DIGEST__:sha(manifest),__IMAP_USER__:config.username,__LOGIN_KEYCHAIN__:config.keychainPath,__KEYCHAIN_SERVICE__:config.keychainService,__ITEM_LABEL__:config.itemLabel,__ACCOUNT_ID__:config.accountId};
 for(const [token,value] of Object.entries(values))configured=configured.replaceAll(token,JSON.stringify(value).slice(1,-1));

 const buildSource=target+'/FixedBackendBridge.generated.swift';await writeFile(buildSource,configured);
 const r=spawnSync('/usr/bin/swiftc',['-import-objc-header',project+'/native/TerminalConfirmation.h','-module-cache-path',project+'/.swift-module-cache',buildSource,'-o',target+'/MailMcpBridge'],{encoding:'utf8'});if(r.status!==0)throw Error('NATIVE_BUILD_FAILED');
 const verify=spawnSync(target+'/MailMcpBridge',['--verify-stage'],{encoding:'utf8'});if(verify.status!==0||verify.stdout!=='RELEASE_INTEGRITY_OK\n')throw Error('INTEGRITY_FAILED_'+(verify.stderr?.trim()==='INTEGRITY_REJECTED'?'REJECTED':String(verify.status)));
 const gate=spawnSync(target+'/MailMcpBridge',[config.accountId],{encoding:'utf8'});if(gate.status!==1||gate.stderr!=='INSTALLATION_NOT_APPROVED\n')throw Error('STAGE_GATE_FAILED');
 return {manifestSha256:sha(manifest),helperSha256:sha(await readFile(target+'/MailMcpBridge')),fileCount:Object.keys(indexed).length};
}
export async function buildBackend(project,target){
 return withBuildOutput(target,output=>writeBackend(project,output));
}
async function pinnedWorkflowSource(project,sourceProject){
 if(await realpath(project)!==await realpath(sourceProject))return null;
 const git=(args)=>spawnSync('/usr/bin/git',args,{cwd:project,encoding:'utf8'});
 const root=git(['rev-parse','--show-toplevel']);
 if(root.status!==0||root.stdout.trim()!==await realpath(project))return null;
 const head=git(['rev-parse','HEAD']);
 const sourceSha=head.stdout?.trim();
 if(head.status!==0||!/^[a-f0-9]{40}$/.test(sourceSha))return null;
 const tree=git(['ls-tree','-rz',sourceSha,'--',...WORKFLOW_FILES.map(name=>'src/'+name)]);
 if(tree.status!==0)return null;
 const blobs=new Map();
 for(const entry of tree.stdout.split('\0')){
  const match=/^100(?:644|755) blob ([a-f0-9]{40})\t(src\/.+)$/.exec(entry);
  if(match)blobs.set(match[2],match[1]);
 }
 return {sourceSha,blobs};
}
export async function buildWorkflow(project,target,{sourceProject=project}={}){
 return withBuildOutput(target,async output=>{
  const revision=await pinnedWorkflowSource(project,sourceProject);
  await payload(project,output,WORKFLOW_FILES,['@modelcontextprotocol/sdk','zod'],sourceProject);
  const buildSha256=sha(JSON.stringify(await fingerprints(output)));
  let sourceSha=revision?.sourceSha??null;
  if(revision)for(const name of WORKFLOW_FILES){
   const file='src/'+name,bytes=await readFile(output+'/'+file);
   const oid=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
   if(revision.blobs.get(file)!==oid){sourceSha=null;break;}
  }
  await writeFile(output+'/build-identity.json',JSON.stringify({version:SPLIT_VERSION,sourceSha,buildSha256})+'\n');
  return {files:await fingerprints(output)};
 });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const project=process.cwd(),mode=process.argv[2];
 const builders=new Map([['backend',buildBackend],['workflow',buildWorkflow],['employee',buildEmployee]]);
 const build=builders.get(mode);
 if(!build||process.argv.length!==3)throw Error('BUILD_ARGUMENT_REJECTED');
 const target=project+'/split-stage/'+mode+'-'+SPLIT_VERSION;
 const result=await build(project,target);
 console.log(JSON.stringify({mode,target,...(result.files?{fileCount:Object.keys(result.files).length,treeSha256:sha(JSON.stringify(result.files))}:result)}));
}
