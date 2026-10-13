// Pure preparation only; not connected to the installed server or any credential/API call.
const allowed=new Set(['AUTHENTICATIONFAILED','AUTHORIZATIONFAILED','EXPIRED','UNAVAILABLE',
  'PRIVACYREQUIRED','CONTACTADMIN','NOPERM','CANNOT','INUSE','LIMIT','SERVERBUG','CLIENTBUG']);
export function authenticationDiagnostic(error) {
  const code=typeof error?.serverResponseCode==='string'?error.serverResponseCode.toUpperCase():'';
  return {error:error?.authenticationFailed===true?'AUTH_FAILED':'IMAP_UNAVAILABLE',
    serverResponseCode:allowed.has(code)?code:'UNCLASSIFIED'};
}
