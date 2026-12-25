import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { openInboxConnection } from '../../src/inbox-connection.js';

export function syntheticInbox({body='missing-text', text='Synthetic body', html, beforeBody, receiptDates, changedReadState=false, uidNext=3, uidValidity=777n}={}) {
  const received = new Date('2026-10-14T00:00:00.000Z');
  const attachment = {type:'application/pdf',part:'2',disposition:'attachment',parameters:{name:'synthetic.pdf'},size:42};
  const plain = {type:'text/plain',part:'1'};
  const inline = html===undefined ? plain : {type:'text/html',part:'1'};
  const rows = [1,2].map(uid => ({
    uid, internalDate:receiptDates?receiptDates[uid-1]:received, flags:new Set(), size:100,
    envelope:{date:receiptDates?new Date(uid===1?'2030-01-01':'2000-01-01'):undefined,subject:`Synthetic subject ${uid}`,messageId:`<${uid}@example.invalid>`},
    bodyStructure:uid===1
      ? {type:'multipart/mixed',childNodes:html===undefined&&body==='missing-text'?[attachment]:[inline,attachment]}
      : plain
  }));

  const client = Object.assign(new EventEmitter(), {
    mailbox:{uidValidity,uidNext,readOnly:true},
    connect:async()=>{},
    close:()=>{},
    getMailboxLock:async()=>({release(){}}),
    fetchAll:async range=>rows.filter(({uid})=>{
      const [first,last] = range.split(':').map(Number);
      return last===undefined ? range.split(',').includes(String(uid)) : first<=uid && uid<=last;
    }),
    fetchOne:async (uid,query)=>{
      if (query.internalDate && body==='expunged') return false;
      const row = rows[uid-1];
      if (query.internalDate && body==='outside') return {...row,internalDate:new Date('2025-12-31T23:59:59Z')};
      if (query.bodyStructure && beforeBody) await beforeBody();
      if (query.flags && !query.bodyStructure && changedReadState) return {...row,flags:new Set(['\\Seen'])};
      return row;
    },
    download:async uid=>{
      if (uid===1 && html!==undefined) return {meta:{contentType:'text/html'},content:Readable.from([html])};
      if (uid===1 && body==='missing-text') throw Error('No text part to download');
      const unsupported = uid===1 && body==='unsupported-mime';
      return {
        meta:{contentType:unsupported?'application/octet-stream':'text/plain'},
        content:Readable.from([unsupported?'discarded bytes':text])
      };
    }
  });
  return openInboxConnection({
    config:()=>({host:'imap.example.invalid',user:'primary',pass:'synthetic'}),
    clientFactory:()=>client
  });
}
