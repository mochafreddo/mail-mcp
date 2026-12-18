import {readFileSync} from 'node:fs';

const safe=new Set(['CONFIG_REQUIRED','CONFIG_REJECTED','MIGRATION_REQUIRED','MCP_CONFIG_MISMATCH','ACCOUNT_REJECTED','EXPLICIT_START_REQUIRED','ALREADY_INITIALIZED','DELIVERY_ID_REJECTED','DELIVERY_RECONCILIATION_REQUIRED','SEND_NOT_RESERVED','MCP_ADAPTER_REQUIRED','READ_STATE_CHANGED','UIDVALIDITY_RESET_REQUIRED','STALE_UID','CURSOR_REJECTED','STATE_LOCKED','STATE_REJECTED','STATE_PATH_REJECTED','INTEGRITY_REJECTED','INSTALLATION_NOT_APPROVED','KEYCHAIN_LOCKED','KEYCHAIN_AUTH_FAILED','KEYCHAIN_USER_INTERACTION_REQUIRED','KEYCHAIN_ITEM_NOT_FOUND','KEYCHAIN_UNAVAILABLE','MCP_UNAVAILABLE','OUTPUT_REJECTED','AUTH_FAILED','IMAP_UNAVAILABLE','TIMEOUT','NOT_FOUND','OUTSIDE_START_BOUNDARY','NO_TEXT_BODY','MESSAGE_TOO_LARGE','RECEIVED_DATE_REQUIRED']);
const monitorEvidence=process.argv[2]==='--monitor-evidence';
const startedAt=new Date().toISOString(),start=performance.now();
let stage='configuration',action,ContinuityError;

function buildIdentity(){
  try{
    const value=JSON.parse(readFileSync(new URL('../build-identity.json',import.meta.url),'utf8'));
    if(typeof value.version==='string'&&/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value.version)&&
       (value.sourceSha===null||(typeof value.sourceSha==='string'&&/^[a-f0-9]{40}$/.test(value.sourceSha)))&&
       typeof value.buildSha256==='string'&&/^[a-f0-9]{64}$/.test(value.buildSha256)){
      return {version:value.version,sourceSha:value.sourceSha,buildSha256:value.buildSha256};
    }
  }catch{}
  return null;
}

function report(outcome){
  if(!monitorEvidence)return;
  process.stderr.write(JSON.stringify({event:'mailbox-workflow',action,startedAt,
    durationMs:Math.round(performance.now()-start),attempts:1,build:buildIdentity(),...outcome})+'\n');
}

try{
  ({ ContinuityError }=await import('./typed/external-errors.ts'));
  const { workflow,workflowRequest }=await import('./mailbox-workflow.js');
  const { withCatchupAdapter }=await import('./backend-client.js');
  stage='request';
  let input='';for await(const chunk of process.stdin){input+=chunk;if(Buffer.byteLength(input)>4096)throw Error('INPUT_REJECTED');}
  const request=workflowRequest.parse(JSON.parse(input));
  action=request.action;
  stage='workflow';
  const result=request.action==='next'||request.action==='activate'
    ?await withCatchupAdapter(mail=>workflow(request,{mail}))
    :await workflow(request);
  report({status:result.status});
  process.stdout.write(JSON.stringify(result)+'\n');
}catch(failure){
  const error=safe.has(failure?.message)?failure.message:'INPUT_OR_RUNTIME_REJECTED';
  report(ContinuityError&&failure instanceof ContinuityError
    ?{error,stage:'mailbox-continuity',continuity:failure.continuity}
    :{error,stage});
  process.stdout.write(JSON.stringify({error})+'\n');
  process.exitCode=1;
}
