import { boundarySchema } from './typed/runtime-config.ts';

function resolveBoundary(choice,timeZone,now) {
  if(choice==='all') return {date:null,timeZone:'UTC',utc:null};

  let date;
  if(choice==='one-year'||choice==='three-months'){
    const today=Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone).toPlainDate();
    date=today.subtract(choice==='one-year'?{years:1}:{months:3});
  }else{
    if(typeof choice!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(choice)) throw Error('INVALID_RECEIPT_DATE');
    date=Temporal.PlainDate.from(choice);
  }
  const midnight=date.toZonedDateTime(timeZone);
  return {date:date.toString(),timeZone,utc:new Date(midnight.epochMilliseconds).toISOString()};
}

export function previewReceiptBoundary({existing,choice='all',timeZone=Temporal.Now.timeZoneId(),now=new Date()}={}) {
  const startBoundary=boundarySchema.parse(existing===undefined?resolveBoundary(choice,timeZone,now):existing);
  const display=startBoundary.date===null?'전체 이력':`${startBoundary.date} 00:00 (${startBoundary.timeZone})`;
  return {startBoundary,display};
}
