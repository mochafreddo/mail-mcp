import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { ImapFlow } from 'imapflow';
import { ReadOnlyMail } from '../src/mail.js';
import { LocalMail } from '../src/local-mail.js';

// Test-only loopback transport, synthetic credentials and synthetic mail.
// The production config cannot select this server or disable TLS.
test('real ImapFlow wire uses EXAMINE and BODY.PEEK; no write command; unread flag preserved', async () => {
  const commands = [];
  const sockets = new Set();
  const flags = new Set();
  const raw = Buffer.from('From: sender@example.invalid\r\nSubject: Wire Test\r\nContent-Type: text/plain\r\n\r\nWire fixture body.\r\n');
  const envelope = '(NIL "Wire Test" ((NIL NIL "sender" "example.invalid")) NIL NIL NIL NIL NIL NIL "<wire@example.invalid>")';
  const body=Buffer.from('Wire fixture body.\r\n');
  const mime=Buffer.from('Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n');
  const structure=`(("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" ${body.length} 1 NIL ("INLINE" NIL) NIL NIL) ("APPLICATION" "PDF" ("NAME" "private.pdf") NIL NIL "BASE64" 100 NIL ("ATTACHMENT" ("FILENAME" "private.pdf")) NIL NIL) "MIXED" ("BOUNDARY" "mock") NIL NIL NIL)`;
  const fake = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    socket.write('* OK [CAPABILITY IMAP4rev1] synthetic IMAP ready\r\n');
    let buffer = '';
    socket.on('data', data => {
      buffer += data.toString();
      let pos;
      while ((pos = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0,pos); buffer = buffer.slice(pos+2);
        const space = line.indexOf(' '); const tag = line.slice(0,space); const command = line.slice(space+1);
        commands.push(command.replace(/^LOGIN .*/i, 'LOGIN [synthetic credentials]'));
        if (/^CAPABILITY$/i.test(command)) socket.write('* CAPABILITY IMAP4rev1\r\n');
        else if (/^LOGIN /i.test(command)) { /* mock authentication */ }
        else if (/^LIST /i.test(command)) socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
        else if (/^LSUB /i.test(command)) socket.write('* LSUB (\\HasNoChildren) "/" "INBOX"\r\n');
        else if (/^EXAMINE /i.test(command)) {
          socket.write('* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* OK [UIDVALIDITY 777] valid\r\n* OK [UIDNEXT 18] next\r\n');
          socket.write(`${tag} OK [READ-ONLY] examined\r\n`); continue;
        } else if (/^UID SEARCH /i.test(command)) socket.write('* SEARCH 17\r\n');
        else if (/^(UID )?FETCH /i.test(command)) {
          if (/BODY\.PEEK\[\]/i.test(command)) {
            socket.write(`* 1 FETCH (UID 17 BODY[]<0> {${raw.length}}\r\n`); socket.write(raw); socket.write(')\r\n');
          } else if (/BODY\.PEEK\[1/i.test(command)) {
            socket.write(`* 1 FETCH (UID 17 RFC822.SIZE ${raw.length}`);
            if (/BODY\.PEEK\[1\.MIME\]/i.test(command)) {socket.write(` BODY[1.MIME] {${mime.length}}\r\n`);socket.write(mime);}
            if (/BODY\.PEEK\[1\]/i.test(command)) {socket.write(` BODY[1]<0> {${body.length}}\r\n`);socket.write(body);}
            socket.write(')\r\n');
          } else socket.write(`* 1 FETCH (UID 17 FLAGS () RFC822.SIZE ${raw.length} ENVELOPE ${envelope} BODYSTRUCTURE ${structure})\r\n`);
        } else {
          if (/^(SELECT|STORE|UID STORE|APPEND|EXPUNGE|CLOSE|DELETE|CREATE|RENAME|COPY|UID COPY|MOVE|UID MOVE|SUBSCRIBE|UNSUBSCRIBE)\b/i.test(command)) flags.add('WRITE_ATTEMPT');
          socket.write(`${tag} BAD command outside fixture allowlist\r\n`); continue;
        }
        socket.write(`${tag} OK done\r\n`);
      }
    });
  });
  await new Promise((resolve,reject) => { fake.once('error',reject); fake.listen(0,'127.0.0.1',resolve); });
  const mail = new ReadOnlyMail({
    config: () => ({ host:'imap.example.invalid',user:'primary',pass:'synthetic',allowedMailboxes:['INBOX'] }),
    clientFactory: options => new ImapFlow({ ...options, host:'127.0.0.1',port:fake.address().port,secure:false,doSTARTTLS:false })
  });
  try {
    const listed = await mail.list({}); assert.equal(listed.messages[0].read,false);
    const searched = await mail.search({filters:{unread:true}}); assert.equal(searched.messages[0].uid,17);
    const fetched = await mail.fetch({uid:17,uidValidity:'777'}); assert.match(fetched.text,/Wire fixture body/); assert.equal(fetched.read,false);
    assert.equal((await mail.list({})).messages[0].read,false);
    assert.equal(commands.filter(c=>/^EXAMINE /i.test(c)).length,4);
    assert.ok(commands.some(c=>/^UID FETCH 17 .*BODY\.PEEK\[\]<0\.2097153>/i.test(c)),JSON.stringify(commands));
    const start=commands.length;
    const local=new LocalMail({config:()=>({host:'imap.example.invalid',user:'primary',pass:'synthetic',allowedMailboxes:['INBOX']}),clientFactory:options=>new ImapFlow({...options,host:'127.0.0.1',port:fake.address().port,secure:false,doSTARTTLS:false})});
    const checked=await local.check();assert.equal(checked.status,'LOCAL_MAIL_READONLY_OK');assert.equal(checked.readStatePreserved,true);
    const localCommands=commands.slice(start);
    assert.ok(localCommands.some(c=>/^FETCH 1:1 /i.test(c)),JSON.stringify(localCommands));
    assert.ok(localCommands.some(c=>/BODY\.PEEK\[1\]/i.test(c)),JSON.stringify(localCommands));
    assert.equal(localCommands.some(c=>/BODY\.PEEK\[\]|BODY\.PEEK\[2|SEARCH ALL/i.test(c)),false);
    assert.equal(flags.size,0);
    for (const command of commands) assert.match(command,/^(CAPABILITY|LOGIN|LIST|LSUB|EXAMINE|UID SEARCH|UID FETCH|FETCH)\b/i);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve=>fake.close(resolve));
  }
});
