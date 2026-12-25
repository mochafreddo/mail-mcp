import net from 'node:net';
import {once} from 'node:events';
import {ImapFlow} from 'imapflow';
import {openInboxConnection} from '../../src/inbox-connection.js';

export async function loopbackImap(t,mailbox) {
  const sockets=new Set();
  let logins=0;
  const imap=net.createServer(socket=>{
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.on('error',()=>{});
    socket.write('* OK [CAPABILITY IMAP4rev1] synthetic ready\r\n');
    let buffer='';
    socket.on('data',data=>{
      buffer+=data;
      while(buffer.includes('\r\n')) {
        const end=buffer.indexOf('\r\n');
        const [tag,...parts]=buffer.slice(0,end).split(' ');
        buffer=buffer.slice(end+2);
        const command=parts.join(' ');
        if(mailbox.silentOn?.test(command)) continue;
        if(parts[0]==='LOGIN') {
          logins++;
          if(!command.includes(mailbox.password)) {socket.write(`${tag} NO [AUTHENTICATIONFAILED] rejected\r\n`);continue;}
        } else if(command==='CAPABILITY') socket.write('* CAPABILITY IMAP4rev1\r\n');
        else if(/^(LIST|LSUB) /.test(command)) socket.write(`* ${parts[0]} (\\HasNoChildren) "/" "INBOX"\r\n`);
        else if(parts[0]==='EXAMINE') {
          socket.write(`* FLAGS (\\Seen)\r\n* ${mailbox.messages.length} EXISTS\r\n* OK [UIDVALIDITY 777] valid\r\n* OK [UIDNEXT 10] next\r\n${tag} OK [READ-ONLY] examined\r\n`);
          continue;
        } else if(command.startsWith('UID FETCH ')) {
          const ranges=parts[2].split(',').map(range=>range.split(':').map(Number));
          mailbox.messages.forEach((message,index)=>{
            if(ranges.some(([first,last=first])=>first<=message.uid&&message.uid<=last)) {
              socket.write(`* ${index+1} FETCH (${fetchItems(message,command)})\r\n`);
            }
          });
        } else {
          socket.write(`${tag} BAD command outside fixture allowlist\r\n`);
          continue;
        }
        socket.write(`${tag} OK done\r\n`);
      }
    });
  });
  imap.listen(0,'127.0.0.1');
  await once(imap,'listening');
  const drop=()=>Promise.all([...sockets].map(socket=>{socket.destroy();return once(socket,'close');}));
  t.after(async()=>{await drop();imap.close();});
  const {port}=imap.address();
  return {
    drop,
    get logins(){return logins;},
    connect:options=>openInboxConnection({...options,
      clientFactory:imapOptions=>new ImapFlow({...imapOptions,host:'127.0.0.1',port,secure:false,doSTARTTLS:false,socketTimeout:300})})
  };
}

function fetchItems({uid,subject='Report',from=[['Sender','sender']],to=[],messageId=`<${uid}@example.invalid>`,filename='report.pdf',subtype='PDF',attachments=1,markSeen=false,text='Synthetic body'},command) {
  const addresses=list=>list.length?`(${list.map(([name,user])=>`("${name}" NIL "${user}" "example.invalid")`).join('')})`:'NIL';
  const mime='Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n';
  const items=[`UID ${uid}`,`FLAGS (${markSeen&&!command.includes('ENVELOPE')?'\\Seen':''})`,'INTERNALDATE "01-Feb-2026 00:00:00 +0000"',`RFC822.SIZE ${text.length}`];
  if(command.includes('ENVELOPE')) items.push(`ENVELOPE ("01 Jan 2026 00:00:00 +0000" "${subject}" ${addresses(from)} NIL NIL ${addresses(to)} NIL NIL NIL "${messageId}")`);
  if(command.includes('BODYSTRUCTURE')) items.push(`BODYSTRUCTURE (("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" ${text.length} 1) ${`("APPLICATION" "${subtype}" ("NAME" "${filename}") NIL NIL "BASE64" 42) `.repeat(attachments)}"MIXED")`);
  if(command.includes('BODY.PEEK[1.MIME]')) items.push(`BODY[1.MIME] {${mime.length}}\r\n${mime}`);
  if(command.includes('BODY.PEEK[1]')) items.push(`BODY[1]<0> {${text.length}}\r\n${text}`);
  return items.join(' ');
}
