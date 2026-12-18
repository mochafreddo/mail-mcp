import test from 'node:test';
import assert from 'node:assert/strict';
import { configureReceiptTests, checkReceiptAccess } from './fixtures/receipt-access.mjs';
import { previewReceiptBoundary } from '../src/receipt-boundary.js';
import { boundarySchema } from '../src/typed/runtime-config.ts';

const timeZone='Asia/Seoul';
const march={date:'2026-03-01',timeZone,utc:'2026-02-28T15:00:00.000Z'};
const all={date:null,timeZone:'UTC',utc:null};

test('setup previews the exact fixed boundary and preserves it on upgrade',()=>{
  assert.deepEqual(previewReceiptBoundary(),{startBoundary:all,display:'전체 이력'});
  assert.deepEqual(previewReceiptBoundary({choice:'2026-03-01',timeZone}),
    {startBoundary:march,display:'2026-03-01 00:00 (Asia/Seoul)'});
  const now=new Date('2026-05-31T15:00:00Z');
  assert.deepEqual(previewReceiptBoundary({choice:'three-months',timeZone,now}).startBoundary,march);
  assert.deepEqual(previewReceiptBoundary({choice:'one-year',timeZone,now:new Date('2024-02-29T01:00Z')}).startBoundary,
    {date:'2023-02-28',timeZone,utc:'2023-02-27T15:00:00.000Z'});
  assert.equal(previewReceiptBoundary({choice:'three-months',timeZone:'America/New_York',now:new Date('2024-05-31T18:00Z')}).startBoundary.utc,'2024-02-29T05:00:00.000Z');
  for(const existing of [march,all]){
    assert.deepEqual(previewReceiptBoundary({existing,choice:'one-year',timeZone:'UTC'}).startBoundary,existing);
  }
  for(const choice of ['2026-02-29','2026-03-01T12:00','unknown']){
    assert.throws(()=>previewReceiptBoundary({choice,timeZone}));
  }
  assert.throws(()=>previewReceiptBoundary({existing:{...march,utc:null}}));
  assert.throws(()=>previewReceiptBoundary({choice:'2011-12-30',timeZone:'Pacific/Apia'}));
});

test('only an explicit all-history boundary can omit a cutoff',()=>{
  assert.deepEqual(boundarySchema.parse(all),all);
  for(const bad of [null,{}, {...march,utc:null},{...all,date:march.date}]){
    assert.equal(boundarySchema.safeParse(bad).success,false);
  }
});

test('headers must still have an eligible receipt date after the date-only query',async()=>{
  const {catchupRead}=await import('../src/catchup-read.js');
  for(const [internalDate,code] of [[undefined,'RECEIVED_DATE_REQUIRED'],[new Date(NaN),'RECEIVED_DATE_REQUIRED'],[new Date('2000-01-01'),'OUTSIDE_START_BOUNDARY']]){
    const mail=catchupRead({read:run=>run({
      mailbox:{uidValidity:777n,uidNext:2},
      fetchAll:async(_,query)=>[{uid:1,internalDate:query.envelope?internalDate:new Date('2026-10-01')}]
    })});
    await assert.rejects(mail.page({uidValidity:'777',afterUid:0,upperUid:1}),
      {code});
  }
});

configureReceiptTests(march);
const before=new Date('2026-02-28T14:59:59.999Z');
const midnight=new Date('2026-02-28T15:00:00.000Z');
const after=new Date('2026-02-28T15:00:00.001Z');
for(const [scenario,receiptDates,eligible] of [
  ['local month change',[before,midnight],[2]],
  ['after midnight',[midnight,after],[1,2]],
  ['missing receipt',[undefined,after],null],
  ['invalid receipt',[new Date(NaN),after],null]
]){
  checkReceiptAccess(march,scenario,receiptDates,eligible);
}
