import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sanitize,diagnosticPayload} from '../../lib/diagnostic-redaction.mjs';

export const recipient='krishnakumar@ohosolutions.in';
export const serverFailure=status=>Number(status)>=500||Number(status)===408||Number(status)===429;
export function incidentContext(req) {
  return {req,requestId:randomUUID(),started:performance.now(),occurredAt:new Date().toISOString()};
}
export function incidentReport(c,status,error,extra={}) {
  const req=c.req||{},headers=req.headers||{};
  let url=req.url;try{if(url)url=new URL(url,'https://'+(headers.host||'crm.invalid')).href;}catch{url='[invalid URL]';}
  const allowed=['content-type','content-length','user-agent','origin','referer','x-forwarded-for','x-real-ip','x-request-id','x-zc-request-id','x-catalyst-request-id','x-oho-request-id'];
  return sanitize({schemaVersion:1,incidentId:c.requestId||randomUUID(),occurredAt:c.occurredAt||new Date().toISOString(),reportedAt:new Date().toISOString(),
    environment:c.app?.config?.environment||process.env.CATALYST_ENVIRONMENT||'unknown',projectId:c.app?.config?.projectId,function:c.functionName||'ohocrm',
    status,request:{method:req.method,url,host:headers.host,headers:Object.fromEntries(allowed.filter(key=>headers[key]).map(key=>[key,headers[key]])),payload:diagnosticPayload(c.requestBody,headers['content-type']),upload:c.upload},
    actor:c.actor||{resolved:false},error:error||new Error(`Server returned HTTP ${status}`),
    diagnostics:{durationMs:Math.round(performance.now()-c.started),queueMs:c.queueMs,loadMs:c.loadMs,datastoreRequests:c.queryCount||0,datastoreMs:Math.round(c.queryMs||0),lastFailedOperation:c.lastFailedOperation,storage:c.direct?'native':'checkpoint',revision:c.revision,node:process.version,memory:process.memoryUsage()},...extra});
}
export async function sendIncident(app,report,{sendMail,logger=console}={}) {
  // The full sanitized report is retained in function logs even if Mail is down.
  logger.error(JSON.stringify({event:'oho_server_incident',...report}));
  let directory;
  try {
    directory=await mkdtemp(join(tmpdir(),'oho-incident-'));
    const path=join(directory,`incident-${report.incidentId}.json`);
    await writeFile(path,JSON.stringify(report,null,2),{mode:0o600});
    const stream=createReadStream(path);
    try {
      await (sendMail||((message)=>app.email().sendMail(message)))({
        from_email:process.env.OHO_ALERT_FROM_EMAIL||process.env.OHO_RESET_FROM_EMAIL||recipient,to_email:[recipient],display_name:'OHO CRM server alerts',
        subject:`[OHO CRM ${report.environment}] ${report.test?'Alert delivery test':`Server issue ${report.status}`} · ${report.incidentId}`,
        html_mode:false,content:`${report.test?'Diagnostic test; no customer operation failed.':'A CRM server issue was captured.'}\nReference: ${report.incidentId}\nEnvironment: ${report.environment}\nFunction: ${report.function}\nUTC: ${report.occurredAt}\nRequest: ${report.request?.method||'JOB'} ${report.request?.url||report.function}\nStatus: ${report.status}\nActor: ${report.actor?.email||report.actor?.name||'not resolved'}\nDuration: ${report.diagnostics?.durationMs} ms\nError: ${report.error?.message||'See diagnostic report'}\n\nThe attached JSON contains the sanitized payload, stack, and available diagnostics. Credentials and binary files are excluded. Client observations are untrusted and do not establish a server-side cause.`,
        attachments:[stream]
      });
    } finally { stream.destroy(); }
    logger.info(JSON.stringify({event:'oho_incident_email_accepted',incidentId:report.incidentId,recipient}));
    return 'accepted';
  } catch(error) {
    logger.error(JSON.stringify({event:'oho_incident_email_failed',incidentId:report.incidentId,error:sanitize(error)}));
    return 'failed';
  } finally {if(directory)await rm(directory,{recursive:true,force:true}).catch(()=>{});}
}

// Intercept the final response so all routes (including early returns) share
// one alert path. Await delivery before finishing the serverless invocation.
export async function observeRequest(req,res,initialize,dispatch) {
  const c=incidentContext(req),end=res.end.bind(res);let delivery;
  res.setHeader('X-OHO-Request-ID',c.requestId);
  res.end=function(...args){
    if(delivery)return res;
    delivery=(async()=>{
      if(serverFailure(res.statusCode)&&!c.clientReport){
        res.setHeader('X-OHO-Incident-ID',c.requestId);
        const report=incidentReport(c,res.statusCode,c.failure);
        const status=await sendIncident(c.app,report);res.setHeader('X-OHO-Alert-Status',status);
      }
      end(...args);
    })();
    return res;
  };
  try {c.app=initialize();await dispatch(c);}
  catch(error){
    c.failure=error;
    if(!res.headersSent){res.statusCode=serverFailure(error.status)?error.status:503;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:'Catalyst backend unavailable. Please retry shortly.',referenceId:c.requestId}));}
    else {console.error(JSON.stringify({event:'oho_response_already_started',incidentId:c.requestId,error:sanitize(error)}));end();}
  }
  finally {try{await delivery;}finally{res.end=end;}}
}
