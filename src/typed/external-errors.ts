// Errors are untrusted input. Only read the named public diagnostics we allow.
export function errorField(error:unknown,key:string):unknown{
 return error!==null&&typeof error==='object'&&key in error?Reflect.get(error,key):undefined;
}
