import test from 'node:test';import assert from 'node:assert/strict';
import {installIncidentReporting} from '../lib/incident-client.ts';
import {readJSON} from '../lib/http.ts';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('browser reports gateway and malformed responses, skips known incidents and cancellations, retries after reconnect',async()=>{
  const saved=Object.fromEntries(['window','location','navigator'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const listeners=new Map();const nav={onLine:true};
  Object.defineProperty(globalThis,'window',{value:{addEventListener:(key,fn)=>listeners.set(key,fn)},configurable:true});
  Object.defineProperty(globalThis,'location',{value:new URL('https://crm.test/app/?module=enquiries'),configurable:true});
  Object.defineProperty(globalThis,'navigator',{value:nav,configurable:true});
  const reports=[];let result=Response.json({ok:true});let rejected;
  const nativeFetch=async(input,init)=>{
    if(String(input).includes('/api/client-error')){reports.push(JSON.parse(init.body));return Response.json({ok:true});}
    if(rejected)throw rejected;return result;
  };
  try{
    const monitored=installIncidentReporting(nativeFetch);
    await readJSON(await monitored('/api/crm'));await tick();assert.equal(reports.length,0);
    result=new Response('',{status:502});await monitored('/api/crm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'lead',password:'HIDE'})});await tick();
    assert.equal(reports.length,1);assert.equal(reports[0].type,'gateway');assert.equal(reports[0].payload.id,'lead');assert.ok(!JSON.stringify(reports).includes('HIDE'));
    result=new Response('',{headers:{'content-type':'application/json'}});await assert.rejects(readJSON(await monitored('/api/crm')),/incomplete/);await tick();assert.equal(reports.length,2);assert.equal(reports[1].type,'incomplete-response');
    result=new Response('',{status:503,headers:{'X-OHO-Incident-ID':'server-captured'}});await assert.rejects(readJSON(await monitored('/api/crm')));await tick();assert.equal(reports.length,2);
    result=new Response('not json',{status:403});await assert.rejects(readJSON(await monitored('/api/crm')));await tick();assert.equal(reports.length,2);
    rejected=new DOMException('Cancelled','AbortError');await assert.rejects(monitored('/api/crm'));await tick();assert.equal(reports.length,2);
    nav.onLine=false;rejected=new TypeError('Failed to fetch');await assert.rejects(monitored('/api/crm'));await tick();assert.equal(reports.length,2);
    nav.onLine=true;listeners.get('online')();await tick();assert.equal(reports.length,3);assert.equal(reports[2].type,'network');
    rejected=undefined;result=new Response('',{status:503});await monitored('https://other.test/api/crm');await tick();assert.equal(reports.length,3);
  }finally{
    listeners.get('pagehide')?.();
    for(const [key,descriptor]of Object.entries(saved)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
  }
});
