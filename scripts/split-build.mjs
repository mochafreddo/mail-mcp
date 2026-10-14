import { mkdir,copyFile,readFile,writeFile,readdir,lstat,realpath,chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const SPLIT_VERSION='0.6.0';
export const BACKEND_FILES=['backend-index.js','backend-server.js','backend-mail.js','backend-protocol.js','mail-protocol.js','mailbox-runtime.js','catchup-mail.js','local-mail.js','mail.js','session-mail.js','diagnostic-status.js','accounts.js'];
BACKEND_FILES.push(...BACKEND_FILES.filter(n=>!n.endsWith('index.js')).map(n=>'typed/'+n.replace(/\.js$/,'.ts')),'typed/external-errors.ts','typed/mailparser.d.ts');
export const WORKFLOW_FILES=['backend-client.js','backend-request.js','backend-protocol.js','mail-protocol.js','mailbox-workflow.js','typed/mailbox-workflow.ts','typed/atomic-store.ts'];
WORKFLOW_FILES.push('typed/backend-client.ts','typed/backend-protocol.ts','typed/mail-protocol.ts','typed/external-errors.ts');
const sha=b=>createHash('sha256').update(b).digest('hex');
async function copyTree(source,target){const s=await lstat(source);if(s.isSymbolicLink())throw Error('BUILD_SYMLINK_REJECTED');if(s.isDirectory()){await mkdir(target,{recursive:true});for(const n of await readdir(source))if(n!=='.bin')await copyTree(source+'/'+n,target+'/'+n);}else if(s.isFile()){await mkdir(path.dirname(target),{recursive:true});await copyFile(source,target);}else throw Error('BUILD_FILE_REJECTED');}
export async function fingerprints(root){const files={};async function scan(dir){for(const n of (await readdir(dir)).sort()){const f=dir+'/'+n,s=await lstat(f);if(s.isSymbolicLink())throw Error('BUILD_SYMLINK_REJECTED');if(s.isDirectory())await scan(f);else files[path.relative(root,f)]=sha(await readFile(f));}}await scan(root);return files;}
function closure(lock,names){const found=new Set();function resolve(owner,name){let p=owner;while(p){const k=p+'/node_modules/'+name;if(lock.packages[k])return k;const i=p.lastIndexOf('/node_modules/');p=i<0?'':p.slice(0,i);}const k='node_modules/'+name;if(lock.packages[k])return k;throw Error('LOCK_DEPENDENCY_MISSING');}
 function visit(key){if(found.has(key))return;const p=lock.packages[key];if(!p||p.dev)throw Error('DEV_PACKAGE_REJECTED');found.add(key);for(const n of Object.keys(p.dependencies||{}))visit(resolve(key,n));for(const n of Object.keys(p.optionalDependencies||{})){try{visit(resolve(key,n));}catch(e){if(e.message!=='LOCK_DEPENDENCY_MISSING')throw e;}}}
 for(const n of names)visit(resolve('',n));return [...found].sort();}
async function payload(project,target,files,names,sourceProject=project){if(existsSync(target))throw Error('NO_OVERWRITE');await mkdir(target,{recursive:true});
 const lock=JSON.parse(await readFile(project+'/package-lock.json','utf8'));
 for(const n of files)await copyTree(sourceProject+'/src/'+n,target+'/src/'+n);
 const deps={};for(const n of names)deps[n]=lock.packages[''].dependencies[n];
 await writeFile(target+'/package.json',JSON.stringify({name:'mail-fixed-split',version:SPLIT_VERSION,private:true,type:'module',dependencies:deps},null,2)+'\n');
 for(const k of closure(lock,names))if(existsSync(project+'/'+k))await copyTree(project+'/'+k,target+'/'+k);
 await copyFile(await realpath(process.execPath),target+'/node');await chmod(target+'/node',0o500);
 // Relative imports cannot escape the explicitly selected source closure.
 for(const n of files){const source=await readFile(target+'/src/'+n,'utf8');for(const m of source.matchAll(/(?:from\s*|import\s*)['"](\.[^'"]+)['"]/g)){const resolved=path.resolve(target+'/src',path.dirname(n),m[1]);if(!resolved.startsWith(path.resolve(target+'/src')+'/')||!existsSync(resolved))throw Error('SOURCE_CLOSURE_REJECTED');}}
}
export async function buildBackend(project,target){
 const config=JSON.parse(await readFile(process.env.MAIL_MCP_BUILD_CONFIG || project+'/config/example.json','utf8'));

 if(typeof config.installRoot!=='string'||!/^\/[A-Za-z0-9._/ +\-]+$/.test(config.installRoot)||config.timeZone!=='Etc/UTC'||!/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(config.startUtc))throw Error('CONFIG_REJECTED');
 await payload(project,target+'/payload',BACKEND_FILES,['@modelcontextprotocol/sdk','zod','imapflow','mailparser']);
 target=await realpath(target); // macOS /tmp and /var aliases must match the native symlink guard.
 const files=await fingerprints(target+'/payload');const indexed=Object.fromEntries(Object.entries(files).map(([k,v])=>['payload/'+k,v]));
 const manifest=JSON.stringify({version:SPLIT_VERSION,files:indexed},null,2)+'\n';await writeFile(target+'/manifest.json',manifest);
 const source=(await readFile(project+'/native/FixedBackendBridge.swift','utf8')).replace('__INSTALL_ROOT__',config.installRoot).replace('__STAGE_ROOT__',target).replace('__MANIFEST_DIGEST__',sha(manifest));
 let configured=source;
 for(const [key,token] of Object.entries({username:'__IMAP_USER__',host:'__IMAP_HOST__',keychainPath:'__LOGIN_KEYCHAIN__',keychainService:'__KEYCHAIN_SERVICE__',itemLabel:'__ITEM_LABEL__',startUtc:'__START_UTC__',timeZone:'__TIME_ZONE__'})){const value=config[key];if(typeof value!=='string'||!/^[A-Za-z0-9@._:/ +\-]+$/.test(value))throw Error('CONFIG_REJECTED');configured=configured.replaceAll(token,value);}

 const buildSource=target+'/FixedBackendBridge.generated.swift';await writeFile(buildSource,configured);
 const r=spawnSync('/usr/bin/swiftc',['-import-objc-header',project+'/native/TerminalConfirmation.h','-module-cache-path',project+'/.swift-module-cache',buildSource,'-o',target+'/MailMcpBridge'],{encoding:'utf8'});if(r.status!==0)throw Error('NATIVE_BUILD_FAILED');
 const verify=spawnSync(target+'/MailMcpBridge',['--verify-stage'],{encoding:'utf8'});if(verify.status!==0||verify.stdout!=='RELEASE_INTEGRITY_OK\n')throw Error('INTEGRITY_FAILED_'+(verify.stderr?.trim()==='INTEGRITY_REJECTED'?'REJECTED':String(verify.status)));
 const gate=spawnSync(target+'/MailMcpBridge',['primary'],{encoding:'utf8'});if(gate.status!==1||gate.stderr!=='INSTALLATION_NOT_APPROVED\n')throw Error('STAGE_GATE_FAILED');
 return {manifestSha256:sha(manifest),helperSha256:sha(await readFile(target+'/MailMcpBridge')),fileCount:Object.keys(indexed).length};
}
export async function buildWorkflow(project,target,{sourceProject=project}={}){await payload(project,target,WORKFLOW_FILES,['@modelcontextprotocol/sdk','zod'],sourceProject);return {files:await fingerprints(target)};}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const project=process.cwd(),mode=process.argv[2];if(!['backend','workflow'].includes(mode)||process.argv.length!==3)throw Error('BUILD_ARGUMENT_REJECTED');
 const target=project+'/split-stage/'+(mode==='backend'?'backend-'+SPLIT_VERSION:'workflow-'+SPLIT_VERSION);
 const result=await(mode==='backend'?buildBackend:buildWorkflow)(project,target);
 console.log(JSON.stringify({mode,target,...(result.files?{fileCount:Object.keys(result.files).length,treeSha256:sha(JSON.stringify(result.files))}:result)}));
}
