import test from 'node:test';import assert from 'node:assert/strict';import net from 'node:net';
import { ImapFlow } from 'imapflow';import { openInboxConnection } from '../src/inbox-connection.js';import { recentRead } from '../src/recent-read.js';
test('real ImapFlow loopback AUTH=PLAIN refusal is attempted once and returns only safe code',async()=>{
  let connections=0,authCommands=0;const sockets=new Set();
  const server=net.createServer(socket=>{
    connections++;sockets.add(socket);socket.on('close',()=>sockets.delete(socket));
    socket.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] synthetic\r\n');let buffer='';
    socket.on('data',chunk=>{buffer+=chunk.toString();let pos;
      while((pos=buffer.indexOf('\r\n'))>=0){const line=buffer.slice(0,pos);buffer=buffer.slice(pos+2);
        const space=line.indexOf(' '),tag=line.slice(0,space),command=line.slice(space+1);
        if(/^CAPABILITY$/i.test(command))socket.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n`);
        else if(/^AUTHENTICATE PLAIN(?: |$)/i.test(command)){authCommands++;socket.write(`${tag} NO [AUTHORIZATIONFAILED] synthetic private reason\r\n`);}
        else socket.write(`${tag} BAD unsupported mock command\r\n`);
      }
    });
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const connection=openInboxConnection({
    config:()=>({host:'imap.example.invalid',user:'synthetic',pass:'synthetic'}),
    clientFactory:options=>new ImapFlow({...options,host:'127.0.0.1',port:server.address().port,secure:false,doSTARTTLS:false})}),mail=recentRead(connection);
  try {
    await assert.rejects(mail.latest(1),{code:'AUTH_FAILED'});await assert.rejects(mail.latest(1),{code:'AUTH_FAILED'});
    assert.equal(authCommands,1);assert.equal(connections,1);
    assert.deepEqual(connection.diagnostics().failure,{error:'AUTH_FAILED',serverResponseCode:'AUTHORIZATIONFAILED',responseCodeClass:'ALLOWLISTED',taggedStatus:'NO',authMethod:'PLAIN',authCommandCount:1});
    assert.doesNotMatch(JSON.stringify(connection.diagnostics()),/synthetic|private reason/);
  }finally{connection.close();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}
});
