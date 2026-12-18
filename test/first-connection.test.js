import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {createInterface} from 'node:readline';
import {ImapFlow} from 'imapflow';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {discoverInbox} from '../src/typed/discover-inbox.ts';
import {openInboxConnection} from '../src/inbox-connection.js';
import {catchupRead} from '../src/catchup-read.js';
import {createFixedBackendServer} from '../src/backend-server.js';
import {probeMailbox} from '../src/backend-client.js';

const credential=async()=>({user:'synthetic@example.invalid',pass:'synthetic'});
async function wire(t,{generation=777,next=1,deny='',exists=0}={}){
 const commands=[],sockets=new Set();
 const server=net.createServer(socket=>{
  sockets.add(socket);
  socket.on('close',()=>sockets.delete(socket));
  socket.write('* OK [CAPABILITY IMAP4rev1] ready\r\n');
  createInterface({input:socket}).on('line',line=>{
   const [tag,command]=line.split(' ',2);
   commands.push(command);
   if(command===deny)return socket.write(tag+' NO private server text\r\n');
   if(command==='CAPABILITY')socket.write('* CAPABILITY IMAP4rev1\r\n');
   if(command==='LIST')socket.write('* LIST () "/" "INBOX"\r\n');
   if(command==='EXAMINE'){
    socket.write(`* ${exists} EXISTS\r\n* OK [UIDVALIDITY ${generation}] private\r\n`);
    if(next!==null)socket.write(`* OK [UIDNEXT ${next}] private\r\n`);
    return socket.write(tag+' OK [READ-ONLY] examined\r\n');
   }
   socket.write(tag+' OK done\r\n');
  });
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{
  for(const socket of sockets)socket.destroy();
  await new Promise(resolve=>server.close(resolve));
  assert.deepEqual(commands.filter(c=>!['CAPABILITY','LIST','LSUB'].includes(c)),
   deny==='LOGIN'?['LOGIN']:['LOGIN','EXAMINE']);
 });
 return options=>new ImapFlow({...options,host:'127.0.0.1',port:server.address().port,secure:false,doSTARTTLS:false});
}

for(const [name,options,expected] of [
 ['empty INBOX',{generation:888},{stage:'INBOX',uidValidity:'888',uidNext:1}],
 ['populated INBOX',{exists:2,next:18},{stage:'INBOX',uidValidity:'777',uidNext:18}],
 ['login denied',{deny:'LOGIN'},{stage:'AUTHENTICATION',error:'AUTH_FAILED'}],
 ['examine denied',{deny:'EXAMINE'},{stage:'EXAMINE',error:'IMAP_UNAVAILABLE'}],
 ['missing UIDNEXT',{next:null},{stage:'EXAMINE',error:'IMAP_UNAVAILABLE'}],
 ['invalid generation',{generation:0},{stage:'EXAMINE',error:'IMAP_UNAVAILABLE'}]
])test('first connection reads metadata only: '+name,async t=>{
 assert.deepEqual(await discoverInbox(credential,await wire(t,options)),expected);
});

test('credential failure is private and stops before connecting',async()=>{
 let connections=0;
 const result=await discoverInbox(async()=>{throw Error('private credential text');},()=>{connections++;});
 assert.deepEqual(result,{stage:'CREDENTIAL',error:'CREDENTIAL_UNAVAILABLE'});
 assert.equal(connections,0);
});

for(const [name,options,expected] of [
 ['existing account',{exists:2,next:18},{stage:'MCP'}],
 ['changed generation',{generation:888},{stage:'MCP',error:'UIDVALIDITY_RESET_REQUIRED'}],
 ['login denied',{deny:'LOGIN'},{stage:'MCP',error:'AUTH_FAILED'}]
])test('MCP probe reads metadata only: '+name,async t=>{
 const settings={host:'ezmail.bizmeka.com',...await credential()};
 const connection=openInboxConnection({config:()=>settings,clientFactory:await wire(t,options)});
 const backend=createFixedBackendServer(catchupRead(connection),{secret:settings.pass});
 const [client,transport]=InMemoryTransport.createLinkedPair();
 try{
  await backend.connect(transport);
  assert.deepEqual(await probeMailbox(()=>client),expected);
 }finally{connection.close();await backend.close();}
});

test('probe suppresses untrusted transport errors',async()=>{
 assert.deepEqual(await probeMailbox(()=>{throw Error('private path');}),{stage:'MCP',error:'MCP_UNAVAILABLE'});
});
