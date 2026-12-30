import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {sanitize,diagnosticPayload} from '../lib/diagnostic-redaction.mjs';
import {incidentContext,incidentReport,observeRequest,sendIncident} from '../catalyst/cloud/incidents.mjs';
import {acceptClientReport,clientReportDelivered} from '../catalyst/cloud/client-incidents.mjs';

test('nested credentials, embedded JSON, query strings, errors and binary bodies are redacted',()=>{
  const secrets=['PASS123','TOKEN456','COOKIE789','APISECRET','PRIVATEVALUE','NESTEDPASS'];
  const value={password:secrets[0],data:JSON.stringify({access_token:secrets[1],cookie:secrets[2]}),url:'https://x.invalid/api?apiKey=APISECRET&criteria=%7B%22password%22%3A%22NESTEDPASS%22%7D',
    message:'Authorization: Bearer TOKEN456 password="PASS123" session=COOKIE789',privateKey:'PRIVATEVALUE',error:Object.assign(new Error('apiKey=APISECRET'),{code:'ECONNRESET',cause:new Error('password=PASS123')}),binary:Buffer.from('PRIVATEVALUE')};
  const safe=JSON.stringify(sanitize(value));for(const secret of secrets)assert.ok(!safe.includes(secret),secret);
  assert.ok(safe.includes('ECONNRESET'));assert.ok(safe.includes('binary'));
  assert.equal(diagnosticPayload('arbitrary password here','text/plain').omitted,'unparseable request body');
  const cycle={};cycle.self=cycle;assert.equal(sanitize(cycle).self,'[circular]');
});

test('incident report preserves payload, actor, timing and correlation without auth headers',()=>{
  const c=incidentContext({method:'POST',url:'/api/crm?token=HIDEME&module=enquiries',headers:{host:'example.invalid',cookie:'HIDEME',authorization:'HIDEME','content-type':'application/json','user-agent':'test'}});
  Object.assign(c,{actor:{id:'u1',email:'test@example.invalid'},requestBody:JSON.stringify({kind:'transition',id:'lead',note:'test',password:'HIDEME'}),queryCount:3,queryMs:123,app:{config:{environment:'Development',projectId:'p1',projectSecretKey:'HIDEME'}}});
  const report=incidentReport(c,503,new Error('Connection refused'));
  assert.equal(report.request.payload.id,'lead');assert.equal(report.actor.id,'u1');assert.equal(report.diagnostics.datastoreRequests,3);assert.equal(report.incidentId,c.requestId);
  assert.ok(!JSON.stringify(report).includes('HIDEME'));assert.ok(report.error.stack.includes('Connection refused'));
});

test('mail uses fixed recipient and sanitized attachment; temporary file is removed',async()=>{
  const c=incidentContext();const report=incidentReport(c,500,new Error('test'));let attachment;
  const logs=[];const result=await sendIncident(null,report,{logger:{error:line=>logs.push(line),info:line=>logs.push(line)},sendMail:async mail=>{
    assert.deepEqual(mail.to_email,['krishnakumar@ohosolutions.in']);attachment=mail.attachments[0].path;
    const content=JSON.parse(await readFile(attachment,'utf8'));assert.equal(content.incidentId,c.requestId);
  }});
  assert.equal(result,'accepted');await assert.rejects(access(attachment));
  assert.ok(logs.some(line=>line.includes('oho_incident_email_accepted')));
});

test('mail failures are observable and do not throw or recursively send',async()=>{
  let calls=0;const logs=[];
  assert.equal(await sendIncident(null,incidentReport(incidentContext(),503,new Error('test')),{logger:{error:line=>logs.push(line),info(){}},sendMail:async()=>{calls++;throw new Error('password=HIDEME');}}),'failed');
  assert.equal(calls,1);assert.ok(logs.at(-1).includes('oho_incident_email_failed'));assert.ok(!logs.join('').includes('HIDEME'));
});

function response(){return {statusCode:200,headers:{},headersSent:false,ended:false,setHeader(key,value){this.headers[key]=value;},end(body){this.ended=true;this.body=body;}};}
test('observer covers early failures, waits for mail, and never emails a success or normal 4xx',async()=>{
  const oldError=console.error,oldInfo=console.info;console.error=()=>{};console.info=()=>{};
  try{
    for(const status of [200,400,401,403,409,413,428,408,429,500,503]){
      let sent=0;const res=response();
      const app={config:{environment:'Development'},email:()=>({sendMail:async mail=>{sent++;await readFile(mail.attachments[0].path);assert.equal(res.ended,false);}})};
      await observeRequest({method:'GET',url:'/api/crm',headers:{}},res,()=>app,async c=>{c.failure=new Error('database unavailable');res.statusCode=status;res.end('{}');});
      const expected=status>=500||[408,429].includes(status);assert.equal(sent,expected?1:0);assert.equal(res.ended,true);assert.equal(Boolean(res.headers['X-OHO-Incident-ID']),expected);
    }
    const res=response();await observeRequest({headers:{}},res,()=>{throw new Error('boot failure');},async()=>assert.fail());assert.equal(res.statusCode,503);assert.equal(res.ended,true);
  }finally{console.error=oldError;console.info=oldInfo;}
});

test('client reports require authenticated actor, valid target and failure; dedupe after successful delivery',()=>{
  const actor={id:crypto.randomUUID()};const input={id:crypto.randomUUID(),type:'gateway',url:'https://crm.invalid/server/ohocrm/api/crm?token=HIDE',status:502,payload:{password:'HIDE',id:'lead'}};
  assert.throws(()=>acceptClientReport(input),{status:401});
  assert.throws(()=>acceptClientReport({...input,url:'https://crm.invalid/api/client-error'},actor),{status:400});
  assert.throws(()=>acceptClientReport({...input,status:403},actor),{status:400});
  assert.ok(!JSON.stringify(acceptClientReport(input,actor)).includes('HIDE'));
  clientReportDelivered(input,actor);assert.throws(()=>acceptClientReport(input,actor),{status:409});
});
