// Conservative display grouping only. Retain every account/UID reference; never delete or alter mail.
export function groupDuplicates(messages) {
  const groups=[];
  for(const message of messages) {
    const id=typeof message.messageId==='string'?message.messageId.trim():'';
    const key=/^<[^<>\s]+@[^<>\s]+>$/.test(id)?JSON.stringify([id,message.date,message.size,message.from]):null;
    const group=key?groups.find(g=>g.key===key):null;
    if(group) group.messages.push(message); else groups.push({key,messages:[message]});
  }
  return groups.map(g=>({possibleDuplicate:g.messages.length>1,messages:g.messages}));
}
