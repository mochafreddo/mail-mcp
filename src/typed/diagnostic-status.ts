// Untrusted diagnostics are reduced to fixed enums. Never copy raw response/error text.
const allowed=new Set(['AUTHENTICATIONFAILED','AUTHORIZATIONFAILED','EXPIRED','UNAVAILABLE',
  'PRIVACYREQUIRED','CONTACTADMIN','NOPERM','CANNOT','INUSE','LIMIT','SERVERBUG','CLIENTBUG']);
function field(value:unknown,key:string):{value?:unknown;failed:boolean}{
 try{return {value:value!==null&&typeof value==='object'?Reflect.get(value,key):undefined,failed:false};}
 catch{return {failed:true};}
}
export type ResponseCodeClass='ABSENT'|'ALLOWLISTED'|'OUTSIDE_ALLOWLIST'|'EXTRACTION_FAILED';
export type AuthMethod='NOT_OBSERVED'|'PLAIN'|'SASL_LOGIN'|'IMAP_LOGIN'|'OTHER';
export type ExamineResponse={uidNext?:string|null;uidValidity?:string|null};
export function authenticationDiagnostic(error:unknown){
 const response=field(error,'serverResponseCode'),status=field(error,'responseStatus');
 let responseCodeClass:ResponseCodeClass,serverResponseCode='UNCLASSIFIED';
 if(response.failed)responseCodeClass='EXTRACTION_FAILED';
 else if(response.value===undefined)responseCodeClass='ABSENT';
 else if(typeof response.value!=='string'||!response.value.length)responseCodeClass='EXTRACTION_FAILED';
 else{const code=response.value.length<=64?response.value.toUpperCase():'';responseCodeClass=allowed.has(code)?'ALLOWLISTED':'OUTSIDE_ALLOWLIST';if(responseCodeClass==='ALLOWLISTED')serverResponseCode=code;}
 return {error:field(error,'authenticationFailed').value===true?'AUTH_FAILED':'IMAP_UNAVAILABLE',serverResponseCode,responseCodeClass,
  taggedStatus:status.value==='NO'?'NO':status.value==='BAD'?'BAD':'UNCLASSIFIED'};
}
// Called at command rejection, before ImapFlow replaces the parsed response with text.
// Inspect only bracket-code structure; never read the response text value.
export function dispatchResponseDiagnostic(error:unknown){
 try{
 const response=field(error,'response');let code:unknown;let extractionFailed=response.failed;
 if(!extractionFailed){
  if(!response.value||typeof response.value!=='object')extractionFailed=true;
  else{
   const attributes=field(response.value,'attributes');
   if(attributes.failed||!Array.isArray(attributes.value))extractionFailed=true;
   else if(attributes.value.length){
    const first=field(attributes.value,'0'),section=field(first.value,'section');
    if(first.failed||section.failed)extractionFailed=true;
    else if(section.value!==undefined){
     if(!Array.isArray(section.value)||!section.value.length)extractionFailed=true;
     else{const atom=field(section.value,'0'),value=field(atom.value,'value');if(atom.failed||value.failed||typeof value.value!=='string'||!value.value.length)extractionFailed=true;else code=value.value;}
    }
   }
  }
 }
 const classified=authenticationDiagnostic(extractionFailed?{serverResponseCode:null}:{serverResponseCode:code});
 return {serverResponseCode:classified.serverResponseCode,responseCodeClass:classified.responseCodeClass};
 }catch{return {serverResponseCode:'UNCLASSIFIED',responseCodeClass:'EXTRACTION_FAILED' as const};}
}
export function authMethodForCommand(command:unknown,attributes:unknown):AuthMethod|null{
 if(command==='LOGIN')return 'IMAP_LOGIN';
 if(command!=='AUTHENTICATE')return null;
 const first=Array.isArray(attributes)?attributes[0]:undefined;
 const mechanism=field(first,'value').value;
 return mechanism==='PLAIN'?'PLAIN':mechanism==='LOGIN'?'SASL_LOGIN':'OTHER';
}
// Pinned ImapFlow 2.4.0 internal dispatch adapter; wire tests verify this hook.
// Observe only command + mechanism atom, never username, password or continuation bytes.
// A missing/unwritable hook on a real client blocks connect; no logger is enabled.
export function observeAuthentication(client:object,onCommand:(method:AuthMethod)=>void,onFailure?:(safe:ReturnType<typeof dispatchResponseDiagnostic>)=>void,onExamine?:(response:ExamineResponse)=>void):boolean{
 try{
  const original=Reflect.get(client,'exec');if(typeof original!=='function')return false;
  const wrapped=function(this:unknown,...args:unknown[]){
   if(args[0]==='EXAMINE'&&onExamine){
    const options=field(args[2],'untagged').value;
    const ok=field(options,'OK').value;
    const observed:ExamineResponse={};
    onExamine(observed);
    if(typeof ok==='function'){
     args[2]={...Object(args[2]),untagged:{...Object(options),OK:function(this:unknown,response:unknown){
      const attributes=field(response,'attributes').value;
      const section=Array.isArray(attributes)?field(attributes[0],'section').value:undefined;
      if(Array.isArray(section)){
       const name=field(section[0],'value').value;
       const key=typeof name==='string'?name.toUpperCase():null;
       const slot=key==='UIDNEXT'?'uidNext':key==='UIDVALIDITY'?'uidValidity':null;
       if(slot){
        const value=field(section[1],'value').value;
        observed[slot]=observed[slot]===undefined&&section.length===2&&typeof value==='string'&&/^\d{1,20}$/.test(value)?value:null;
       }
      }
      return Reflect.apply(ok,this,[response]);
     }}};
    }
   }
   const method=authMethodForCommand(args[0],args[1]);if(method)onCommand(method);
   const result:unknown=Reflect.apply(original,this,args);
   if(!method)return result;
   return Promise.resolve(result).catch((error:unknown)=>{onFailure?.(dispatchResponseDiagnostic(error));throw error;});
  };
  return Reflect.set(client,'exec',wrapped)&&Reflect.get(client,'exec')===wrapped;
 }catch{return false;}
}
