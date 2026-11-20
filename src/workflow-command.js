import { workflow,workflowRequest } from './mailbox-workflow.js';
import { withCatchupAdapter } from './backend-client.js';
const safe=new Set(['CONFIG_REQUIRED','CONFIG_REJECTED','MIGRATION_REQUIRED','MCP_CONFIG_MISMATCH','ACCOUNT_REJECTED','EXPLICIT_START_REQUIRED','ALREADY_INITIALIZED','DELIVERY_ID_REJECTED','DELIVERY_RECONCILIATION_REQUIRED','SEND_NOT_RESERVED','MCP_ADAPTER_REQUIRED','READ_STATE_CHANGED','UIDVALIDITY_RESET_REQUIRED','STALE_UID','CURSOR_REJECTED','STATE_LOCKED','STATE_REJECTED','STATE_PATH_REJECTED','INTEGRITY_REJECTED','INSTALLATION_NOT_APPROVED','KEYCHAIN_LOCKED','KEYCHAIN_AUTH_FAILED','KEYCHAIN_USER_INTERACTION_REQUIRED','KEYCHAIN_ITEM_NOT_FOUND','KEYCHAIN_UNAVAILABLE','MCP_UNAVAILABLE','OUTPUT_REJECTED','AUTH_FAILED','IMAP_UNAVAILABLE','TIMEOUT','NOT_FOUND','OUTSIDE_START_BOUNDARY','NO_TEXT_BODY','MESSAGE_TOO_LARGE']);
try{
  let input='';for await(const chunk of process.stdin){input+=chunk;if(Buffer.byteLength(input)>4096)throw Error('INPUT_REJECTED');}
  const request=workflowRequest.parse(JSON.parse(input));
  const status=request.action==='next'?await workflow({action:'status'}):null;
  const result=request.action==='next'&&status.status==='READY'?await withCatchupAdapter(mail=>workflow(request,{mail})):await workflow(request);
  process.stdout.write(JSON.stringify(result)+'\n');
}catch(error){process.stdout.write(JSON.stringify({error:error?.message==='RECEIVED_DATE_REQUIRED'?'RECEIVED_DATE_REQUIRED':safe.has(error?.message)?error.message:'INPUT_OR_RUNTIME_REJECTED'})+'\n');process.exitCode=1;}
