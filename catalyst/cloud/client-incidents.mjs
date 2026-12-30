import {sanitize} from '../../lib/diagnostic-redaction.mjs';
const recent=new Map(),rates=new Map();
const invalid=(message,status=400)=>Object.assign(new Error(message),{status});
export function acceptClientReport(input,actor,now=Date.now()) {
  if(!actor?.id)throw invalid('Sign in to report an issue.',401);
  if(!input||typeof input!=='object'||JSON.stringify(input).length>70000)throw invalid('Invalid incident report.');
  if(!/^[a-f\d-]{36}$/i.test(input.id||'')||!['gateway','incomplete-response','network'].includes(input.type))throw invalid('Invalid incident report.');
  let url;try{url=new URL(input.url);}catch{throw invalid('Invalid incident URL.');}
  if(!/^\/(?:server\/ohocrm\/)?api\/(crm|documents|identity)$/.test(url.pathname))throw invalid('Invalid incident endpoint.');
  const status=Number(input.status)||0;
  if(status!==0&&status!==408&&status!==429&&!(status>=500&&status<600)&&input.type!=='incomplete-response')throw invalid('Not a server incident.');
  for(const [key,value]of recent)if(value<now-3600000)recent.delete(key);
  if(recent.has(actor.id+':'+input.id))throw invalid('Incident already reported.',409);
  for(const [key,value]of rates)if(value.start<now-60000)rates.delete(key);
  const rate=rates.get(actor.id)||{start:now,count:0};
  if(rate.count>=60)throw invalid('Too many incident reports. Retry shortly.',429);
  rate.count++;rates.set(actor.id,rate);
  if(recent.size>5000)recent.delete(recent.keys().next().value);
  // Mark only after delivery is accepted; failed mail can be retried.
  return sanitize({id:input.id,type:input.type,url:input.url,method:input.method,status,occurredAt:input.occurredAt,durationMs:input.durationMs,payload:input.payload,
    response:input.response,serverRequestId:input.serverRequestId,error:input.error,page:input.page,connection:input.connection});
}
export function clientReportDelivered(input,actor){recent.set(actor.id+':'+input.id,Date.now());}
