import { errorField } from './external-errors.ts';
// Pure preparation only; not connected to the installed server or any credential/API call.
const allowed=new Set(['AUTHENTICATIONFAILED','AUTHORIZATIONFAILED','EXPIRED','UNAVAILABLE',
  'PRIVACYREQUIRED','CONTACTADMIN','NOPERM','CANNOT','INUSE','LIMIT','SERVERBUG','CLIENTBUG']);
export function authenticationDiagnostic(error:unknown) {
  const value=errorField(error,'serverResponseCode');
  const code=typeof value==='string'?value.toUpperCase():'';
  return {error:errorField(error,'authenticationFailed')===true?'AUTH_FAILED':'IMAP_UNAVAILABLE',
    serverResponseCode:allowed.has(code)?code:'UNCLASSIFIED'};
}
