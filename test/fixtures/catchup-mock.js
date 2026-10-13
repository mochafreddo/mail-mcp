import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createCatchupServer } from '../../src/catchup-server.js';
const initial={uidValidity:'777',afterUid:10,upperUid:10};
const mail={baseline:async()=>({messages:[],cursor:initial,baseline:true,hasMore:false}),
  page:async()=>({uidValidity:'777',messages:Array.from({length:8},(_,i)=>({uid:11+i})),
    window:{...initial,upperUid:18},nextCursor:{...initial,afterUid:18,upperUid:18},hasMore:false}),
  windowBody:async()=>({text:'synthetic',readStatePreserved:true}),latest:async()=>({messages:[]}),recentSearch:async()=>({messages:[]}),recentBody:async()=>({text:'synthetic'})};
await createCatchupServer(mail,'primary').connect(new StdioServerTransport());
