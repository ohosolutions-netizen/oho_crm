// Sends one clearly labelled diagnostic email. Uses the local Catalyst CLI
// session in memory; no credentials are written to source or printed.
import {createRequire} from 'node:module';
import {join,basename} from 'node:path';
import {readFile} from 'node:fs/promises';
import {config} from './client.mjs';
import {incidentContext,incidentReport,sendIncident} from './cloud/incidents.mjs';
const require=createRequire(import.meta.url);
const cliRoot=process.env.CATALYST_CLI_ROOT||join(process.env.APPDATA,'npm','node_modules','zcatalyst-cli','lib');
const Credential=require(join(cliRoot,'authentication','credential.js')).default;
const c=incidentContext({method:'TEST',url:'/diagnostic-email-test',headers:{host:'development.invalid','content-type':'application/json'}});
c.app={config:{projectId:config.projectId,environment:config.environment}};
c.requestBody={test:true,password:'this-value-must-be-redacted'};
const report=incidentReport(c,503,new Error('TEST ONLY: no customer operation failed'),{test:true});
const status=await sendIncident(null,report,{logger:{error:line=>{if(line.includes('oho_incident_email_failed'))console.error(line);},info:line=>console.log(line)},sendMail:async mail=>{
  const form=new FormData();
  for(const [key,value]of Object.entries(mail)){
    if(key==='attachments')for(const stream of value)form.append(key,new Blob([await readFile(stream.path)],{type:'application/json'}),basename(stream.path));
    else form.append(key,Array.isArray(value)?value.join(','):String(value));
  }
  const token=await Credential.getAccessToken();
  const response=await fetch(`https://api.catalyst.zoho.in/baas/v1/project/${config.projectId}/email/send`,{method:'POST',headers:{Authorization:`Zoho-oauthtoken ${token}`,'Catalyst-org':config.organizationId,Environment:config.environment,'X-Catalyst-Environment':config.environment},body:form,signal:AbortSignal.timeout(20000)});
  const data=await response.json();
  if(!response.ok||data.status!=='success')throw new Error(`Mail rejected: HTTP ${response.status}; ${data.data?.error_code||'unknown'}: ${data.data?.message||'unknown'}`);
}});
console.log(JSON.stringify({delivery:status,referenceId:c.requestId,environment:config.environment}));
process.exitCode=status==='accepted'?0:1;
