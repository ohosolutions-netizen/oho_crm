import {sanitize,diagnosticPayload} from './diagnostic-redaction.mjs';
type Observation={id:string;type:string;url:string;method:string;occurredAt:string;durationMs:number;payload:unknown;status?:number;response?:unknown;serverRequestId?:string|null;error?:unknown;page?:string;connection?:unknown};
const responses=new WeakMap<Response,{observation:Observation;reported:boolean}>();
let report:((observation:Observation)=>void)|undefined;
export function incompleteResponse(response:Response,text:string) {
  const entry=responses.get(response);
  if(!entry||entry.reported||response.headers.has('X-OHO-Incident-ID')||response.status>=400&&response.status<500&&![408,429].includes(response.status))return;
  entry.reported=true;
  report?.({...entry.observation,type:'incomplete-response',status:response.status,response:{contentType:response.headers.get('content-type'),characters:text.length,excerpt:sanitize(text.slice(0,2000))},serverRequestId:response.headers.get('X-OHO-Request-ID')});
}

export function installIncidentReporting(nativeFetch:typeof fetch) {
  const pending:Observation[]=[];let flushing=false,timer:ReturnType<typeof setTimeout>|undefined;
  const schedule=()=>{if(!timer&&pending.length)timer=setTimeout(()=>{timer=undefined;void flush();},10000);};
  const flush=async()=>{
    if(flushing||!pending.length||!navigator.onLine)return;
    flushing=true;
    try{
      while(pending.length){
        const response=await nativeFetch('/server/ohocrm/api/client-error',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(pending[0]),signal:AbortSignal.timeout(12000)});
        if(response.ok||response.status===409){pending.shift();continue;}
        if(response.status===401||response.status===403){pending.length=0;break;}
        if(response.status>=400&&response.status<500&&response.status!==429){pending.shift();continue;}
        break;
      }
    }catch{/* Retain sanitized observations in memory until the backend recovers. */}
    finally{flushing=false;schedule();}
  };
  report=observation=>{
    const safe=sanitize({...observation,page:location.origin+location.pathname+location.search}) as Observation;
    // Bound memory on low-end devices. Never persist CRM payloads to localStorage.
    if(pending.length>=100)pending.shift();pending.push(safe);void flush();
  };
  window.addEventListener('online',()=>void flush());
  window.addEventListener('pagehide',()=>{if(timer)clearTimeout(timer);timer=undefined;});
  return async(input:RequestInfo|URL,options?:RequestInit):Promise<Response>=>{
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
    const isCRM=url.origin===location.origin&&/^\/(?:server\/ohocrm\/)?api\/(crm|identity|documents)$/.test(url.pathname);
    if(!isCRM)return nativeFetch(input,options);
    const started=performance.now(),request=input instanceof Request?input:undefined;
    const method=String(options?.method||request?.method||'GET').toUpperCase();
    const headers=new Headers(options?.headers||request?.headers);
    const payload=diagnosticPayload(options?.body,headers.get('content-type')||'');
    const serialized=JSON.stringify(payload);
    const observation:Observation={id:crypto.randomUUID(),type:'gateway',url:url.href,method,occurredAt:new Date().toISOString(),durationMs:0,
      payload:serialized?.length>32000?{omitted:'sanitized payload exceeds 32 KB client report limit',characters:serialized.length}:payload};
    try{
      const response=await nativeFetch(input,options);
      observation.durationMs=Math.round(performance.now()-started);
      const entry={observation,reported:false};responses.set(response,entry);
      if([408,429].includes(response.status)||response.status>=500){
        if(!response.headers.has('X-OHO-Incident-ID')){
          entry.reported=true;report?.({...observation,status:response.status,serverRequestId:response.headers.get('X-OHO-Request-ID'),response:{contentType:response.headers.get('content-type')}});
        }
      }
      return response;
    }catch(error){
      const signal=options?.signal||request?.signal;
      if(!signal?.aborted&&!(error instanceof DOMException&&error.name==='AbortError'))report?.({...observation,type:'network',durationMs:Math.round(performance.now()-started),error:sanitize(error)});
      throw error;
    }
  };
}
