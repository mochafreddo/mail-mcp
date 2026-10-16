import test from 'node:test';import assert from 'node:assert/strict';import net from 'node:net';
import {ImapFlow} from 'imapflow';import {SingleSessionMail} from '../src/session-mail.js';
// Synthetic credentials only. Decoded payloads stay in this local fixture's memory.
for(const [method,replyCode,expectedClass] of [['PLAIN','[AUTHORIZATIONFAILED] ','ALLOWLISTED'],['SASL_LOGIN','[AUTHORIZATIONFAILED] ','ALLOWLISTED'],['IMAP_LOGIN','[AUTHORIZATIONFAILED] ','ALLOWLISTED'],['PLAIN','','ABSENT'],['PLAIN','[SYNTHETICUNKNOWN] ','OUTSIDE_ALLOWLIST']])test(`wire ${method}/${expectedClass} preserves synthetic UTF-8/special characters and exposes only fixed failure enums`,async()=>{
 const user='synthetic@example.invalid',password=method==='IMAP_LOGIN'?' synthetic "quote" \\ $&+%=! ':' 앞뒤 공백 "quote" \\ $&+%= é 비밀 synthetic ';
 let connections=0,auth=0,reservations=0,matched=false,phase='',tag='';const sockets=new Set();
 const capability='IMAP4rev1'+(method==='PLAIN'?' AUTH=PLAIN':method==='SASL_LOGIN'?' AUTH=LOGIN':'');
 const server=net.createServer(socket=>{
  connections++;sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.write(`* OK [CAPABILITY ${capability}] synthetic\r\n`);let buffer='';
  const refusal=()=>socket.write(`${tag} NO ${replyCode}synthetic-private-response\r\n`);
  socket.on('data',chunk=>{buffer+=chunk.toString('utf8');let end;
   while((end=buffer.indexOf('\r\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+2);
    if(phase==='plain'){matched=Buffer.from(line,'base64').toString('utf8')===`\0${user}\0${password}`;phase='';refusal();continue;}
    if(phase==='user'){matched=Buffer.from(line,'base64').toString('utf8')===user;phase='pass';socket.write('+ '+Buffer.from('Password:').toString('base64')+'\r\n');continue;}
    if(phase==='pass'){matched=matched&&Buffer.from(line,'base64').toString('utf8')===password;phase='';refusal();continue;}
    const pos=line.indexOf(' ');tag=line.slice(0,pos);const command=line.slice(pos+1);
    if(command==='CAPABILITY')socket.write(`* CAPABILITY ${capability}\r\n${tag} OK done\r\n`);
    else if(command==='AUTHENTICATE PLAIN'){auth++;phase='plain';socket.write('+ \r\n');}
    else if(command==='AUTHENTICATE LOGIN'){auth++;phase='user';socket.write('+ '+Buffer.from('Username:').toString('base64')+'\r\n');}
    else if(command.startsWith('LOGIN ')){
     auth++;const tokens=command.slice(6).match(/"(?:[^"\\]|\\.)*"|[^ ]+/g)||[];
     const decode=t=>t.startsWith('"')?JSON.parse(t):t;matched=tokens.length===2&&decode(tokens[0])===user&&decode(tokens[1])===password;refusal();
    }else socket.write(`${tag} BAD unsupported synthetic command\r\n`);
   }
  });
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const mail=new SingleSessionMail({account:user,config:()=>({host:'example.invalid',user,pass:password,allowedMailboxes:['INBOX']}),reserveAttempt:async()=>{reservations++;},clientFactory:o=>{
  assert.equal(o.logger,false);assert.equal(o.logRaw,false);return new ImapFlow({...o,host:'127.0.0.1',port:server.address().port,secure:false,doSTARTTLS:false});
 }});
 try{
  await assert.rejects(mail.latest(1),{code:'AUTH_FAILED'});await assert.rejects(mail.latest(1),{code:'AUTH_FAILED'});
  assert.equal(matched,true);assert.equal(auth,1);assert.equal(connections,1);assert.equal(reservations,1);
  assert.equal(mail.authMethod,method);assert.equal(mail.authCommandCount,1);assert.equal(mail.diagnostic.responseCodeClass,expectedClass);assert.equal(mail.diagnostic.taggedStatus,'NO');
  assert.doesNotMatch(JSON.stringify(mail.diagnostic),/synthetic|앞뒤|quote|private|password|username|@/);
 }finally{mail.close();for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));}
});
