import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticationDiagnostic } from '../src/diagnostic-status.js';
test('auth diagnostic retains only exact allowlisted public error codes',()=>{
  assert.deepEqual(authenticationDiagnostic({authenticationFailed:true,serverResponseCode:'authenticationfailed'}),{error:'AUTH_FAILED',serverResponseCode:'AUTHENTICATIONFAILED',responseCodeClass:'ALLOWLISTED',taggedStatus:'UNCLASSIFIED'});
  assert.deepEqual(authenticationDiagnostic({authenticationFailed:true,serverResponseCode:'CONTACTADMIN'}),{error:'AUTH_FAILED',serverResponseCode:'CONTACTADMIN',responseCodeClass:'ALLOWLISTED',taggedStatus:'UNCLASSIFIED'});
});
test('raw server message, unknown code, password and username are never forwarded',()=>{
  const result=authenticationDiagnostic({authenticationFailed:true,serverResponseCode:'UNKNOWN synthetic-secret',response:'raw private account',password:'synthetic-secret',username:'private@example.invalid'});
  assert.deepEqual(result,{error:'AUTH_FAILED',serverResponseCode:'UNCLASSIFIED',responseCodeClass:'OUTSIDE_ALLOWLIST',taggedStatus:'UNCLASSIFIED'});
  assert.doesNotMatch(JSON.stringify(result),/synthetic|private|username|password|response"/);
  assert.deepEqual(authenticationDiagnostic(null),{error:'IMAP_UNAVAILABLE',serverResponseCode:'UNCLASSIFIED',responseCodeClass:'ABSENT',taggedStatus:'UNCLASSIFIED'});
});

import {authMethodForCommand,observeAuthentication} from '../src/diagnostic-status.js';
test('response-code absence, unknown values and extraction failures remain distinct without raw data',()=>{
 const unknown=authenticationDiagnostic({serverResponseCode:'UNKNOWN synthetic-secret',responseStatus:'NO'});
 assert.equal(unknown.responseCodeClass,'OUTSIDE_ALLOWLIST');assert.equal(unknown.taggedStatus,'NO');
 assert.equal(authenticationDiagnostic({}).responseCodeClass,'ABSENT');
 assert.equal(authenticationDiagnostic({serverResponseCode:null}).responseCodeClass,'EXTRACTION_FAILED');
 assert.equal(authenticationDiagnostic({serverResponseCode:42}).responseCodeClass,'EXTRACTION_FAILED');
 const hostile=new Proxy({},{get(){throw Error('synthetic-private-value');}});
 const output=authenticationDiagnostic(hostile);assert.equal(output.responseCodeClass,'EXTRACTION_FAILED');assert.equal(output.taggedStatus,'UNCLASSIFIED');assert.doesNotMatch(JSON.stringify(output),/synthetic|private/);
});
test('method observer sees actual command enum only, preserves dispatch and never reads credential payloads',async()=>{
 const poison=new Proxy({},{get(){throw Error('credential must not be inspected');}}),observed=[],sent=[];
 const client={async exec(...args){sent.push(args);return 'ok';}};
 assert.equal(observeAuthentication(client,m=>observed.push(m)),true);
 await client.exec('AUTHENTICATE',[{type:'ATOM',value:'PLAIN'}],poison);
 await client.exec('AUTHENTICATE',[{type:'ATOM',value:'LOGIN'}],poison);
 await client.exec('LOGIN',poison,poison);await client.exec('CAPABILITY',poison);
 assert.deepEqual(observed,['PLAIN','SASL_LOGIN','IMAP_LOGIN']);assert.equal(sent.length,4);
 assert.equal(authMethodForCommand('AUTHENTICATE',[{value:'synthetic-secret'}]),'OTHER');
 assert.equal(authMethodForCommand('CAPABILITY',poison),null);assert.equal(observeAuthentication(Object.freeze({exec(){}}),()=>{}),false);
});

import {dispatchResponseDiagnostic} from '../src/diagnostic-status.js';
test('parsed reply without a bracket code differs from malformed/unavailable reply before library normalization',()=>{
 const privateText={type:'TEXT',get value(){throw Error('raw text must not be inspected');}};
 assert.equal(dispatchResponseDiagnostic({response:{attributes:[privateText]}}).responseCodeClass,'ABSENT');
 assert.equal(dispatchResponseDiagnostic({response:{attributes:[]}}).responseCodeClass,'ABSENT');
 assert.equal(dispatchResponseDiagnostic({response:{}}).responseCodeClass,'EXTRACTION_FAILED');
 const hostileArray=new Proxy([],{get(){throw Error('synthetic-private');}});assert.equal(dispatchResponseDiagnostic({response:{attributes:hostileArray}}).responseCodeClass,'EXTRACTION_FAILED');
 assert.equal(dispatchResponseDiagnostic({response:'synthetic raw response'}).responseCodeClass,'EXTRACTION_FAILED');
 assert.equal(dispatchResponseDiagnostic({response:{attributes:[{section:[]}]}}).responseCodeClass,'EXTRACTION_FAILED');
 const outside=dispatchResponseDiagnostic({response:{attributes:[{section:[{value:'UNKNOWN synthetic-secret'}]}]}});assert.equal(outside.responseCodeClass,'OUTSIDE_ALLOWLIST');assert.doesNotMatch(JSON.stringify(outside),/synthetic|secret/);
});
test('command observer captures only safe reply classification before library overwrites the raw structure',async()=>{
 const error={response:{attributes:[{section:[{value:'AUTHORIZATIONFAILED'}]}]},responseStatus:'NO'},failures=[];
 const client={exec:async()=>{throw error;}};observeAuthentication(client,()=>{},safe=>failures.push(safe));
 await assert.rejects(client.exec('AUTHENTICATE',[{value:'PLAIN'}]));error.response='synthetic normalization containing private text';
 assert.deepEqual(failures,[{serverResponseCode:'AUTHORIZATIONFAILED',responseCodeClass:'ALLOWLISTED'}]);assert.doesNotMatch(JSON.stringify(failures),/synthetic|private/);
});
