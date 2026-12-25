import {execFile} from 'node:child_process';

export function runCommand(command,args,{input='',signal}={}) {
  return new Promise((resolve,reject)=>{
    const child=execFile(command,args,{signal},(error,stdout,stderr)=>{
      if (error && typeof error.code!=='number') reject(error);
      else resolve({status:error?.code??0,stdout,stderr});
    });
    child.stdin.on('error',()=>{}).end(input);
  });
}
