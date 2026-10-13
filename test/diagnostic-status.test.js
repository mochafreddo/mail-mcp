import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticationDiagnostic } from '../src/diagnostic-status.js';
test('auth diagnostic retains only exact allowlisted public error codes',()=>{
  assert.deepEqual(authenticationDiagnostic({authenticationFailed:true,serverResponseCode:'authenticationfailed'}),{error:'AUTH_FAILED',serverResponseCode:'AUTHENTICATIONFAILED'});
  assert.deepEqual(authenticationDiagnostic({authenticationFailed:true,serverResponseCode:'CONTACTADMIN'}),{error:'AUTH_FAILED',serverResponseCode:'CONTACTADMIN'});
});
test('raw server message, unknown code, password and username are never forwarded',()=>{
  const result=authenticationDiagnostic({authenticationFailed:true,serverResponseCode:'UNKNOWN synthetic-secret',response:'raw private account',password:'synthetic-secret',username:'private@example.invalid'});
  assert.deepEqual(result,{error:'AUTH_FAILED',serverResponseCode:'UNCLASSIFIED'});
  assert.doesNotMatch(JSON.stringify(result),/synthetic|private|username|password|response"/);
  assert.deepEqual(authenticationDiagnostic(null),{error:'IMAP_UNAVAILABLE',serverResponseCode:'UNCLASSIFIED'});
});
