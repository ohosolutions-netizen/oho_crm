import {metadata,nativeWorkingState,nativePageWorkingState,nativeHomeWorkingState,mergeNativeRecords,recoverNativeLeases,syncAuthenticationSettings,hasLeadPhoneMatch} from '../native-store.mjs';
import {pageOwnerWhere} from '../page-owner-scope.mjs';
import {quote} from './client.mjs';
import {visibleOwner,hasPermission} from '../../lib/model.ts';
import {directRecordEligible,directActionEligible} from '../direct-write-plan.mjs';
import catalyst from 'zcatalyst-sdk-node';
import {gzipSync} from 'node:zlib';
import {requestContext} from './context.mjs';
import {latest,restore,memory} from '../state.mjs';
import * as crm from '../../app/api/crm/route.ts';
import * as identity from '../../app/api/identity/route.ts';
import {configurePasswordResetEmailSender,configureServerDiagnostics,checkOrigin,context} from '../../lib/server.ts';
import {observeRequest,incidentReport,sendIncident} from './incidents.mjs';
import {acceptClientReport,clientReportDelivered} from './client-incidents.mjs';
import {documents} from './documents.mjs';
import {invalidateReads} from '../read-cache.mjs';
import {nativeDashboardData,nativeDashboardReportState,nativeFollowupWorkingState,nativeHomeState} from '../dashboard-read.mjs';
let cached,tail=Promise.resolve();
configureServerDiagnostics({onError:error=>{const c=requestContext.getStore();if(c)c.failure=error;},onActor:actor=>{const c=requestContext.getStore();if(c)c.actor=actor;}});
async function loadDatabase(commit){if(cached?.revision===commit.Revision)return cached;cached?.db.close();cached=undefined;const restored=await restore(commit);return cached={revision:restored.revision,db:memory(restored.state),count:restored.state.records.length};}
export default async function handler(req,res){
  return observeRequest(req,res,()=>catalyst.initialize(req,{scope:'admin'}),c=>dispatch(req,res,c));
}
async function dispatch(req,res,c){
  const started=performance.now();let ready=started,queued=0;
  let release;
  const acquire=async()=>{if(release)return;const waiting=performance.now();const before=tail;tail=new Promise(resolve=>{release=resolve;});await before;queued+=performance.now()-waiting;};
  // Mutations and checkpoint-backed requests share a database. Native GETs
  // have their own database and must not queue behind an unrelated slow read.
  if(!['GET','HEAD'].includes(req.method)&&!new URL(req.url,'https://crm.invalid').pathname.endsWith('/api/client-error'))await acquire();
  await requestContext.run(c,async()=>{
    try{
      const url=new URL(req.url,'https://'+req.headers.host),path=url.pathname;
      if(path.endsWith('/api/crm')&&!/(?:^|;\s*)oho_crm_session=/.test(req.headers.cookie||'')){
        res.statusCode=401;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:'Sign in to continue.'}));return;
      }
      let body;if(!path.endsWith('/api/documents')&&!['GET','HEAD'].includes(req.method)){if(req.body)body=typeof req.body==='string'?req.body:JSON.stringify(req.body);else{let raw='';for await(const part of req){raw+=part;if(raw.length>2000000)throw Object.assign(new Error('Request too large.'),{status:413});}body=raw;}if(body?.length>2000000)throw Object.assign(new Error('Request too large.'),{status:413});c.requestBody=body;}
      let input;try{input=body?JSON.parse(body):null;}catch{throw Object.assign(new Error('Invalid request body.'),{status:400});}
      if(path.endsWith('/api/client-error')){
        c.clientReport=true;
        if(req.method!=='POST'){res.statusCode=405;res.end();return;}
        checkOrigin(new Request('https://'+req.headers.host+req.url,{headers:req.headers}));
        const state=await metadata();c.db=memory(state);c.direct=true;
        await context();
        const observation=acceptClientReport(input,c.actor);
        const report=incidentReport(c,observation.status||503,new Error('Browser observed a backend failure'),{source:'authenticated-browser',clientObservation:observation});
        report.request.payload=null;
        const delivery=await sendIncident(c.app,report);
        if(delivery==='accepted')clientReportDelivered(input,c.actor);
        res.statusCode=delivery==='accepted'?200:503;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:delivery==='accepted',referenceId:c.requestId}));return;
      }
      const bootstrap=path.endsWith('/api/crm')&&req.method==='GET'&&url.searchParams.get('mode')==='bootstrap';
      const history=path.endsWith('/api/crm')&&req.method==='GET'&&url.searchParams.get('mode')==='history'&&url.searchParams.get('recordHistoryId');
      const page=path.endsWith('/api/crm')&&req.method==='GET'&&url.searchParams.get('mode')==='page';
      const home=path.endsWith('/api/crm')&&req.method==='GET'&&url.searchParams.get('mode')==='home';
      const webhook=path.endsWith('/api/sarvam/webhook');
      const dashboardSection=path.endsWith('/api/crm')&&req.method==='GET'&&url.searchParams.get('mode')==='dashboard'&&['summary','details','conversion','timing'].includes(url.searchParams.get('section'));
      if(dashboardSection){
        try{
        const state=await metadata();c.db=memory(state);c.direct=true;c.nativeRegistry=new Map();
        const user=await context();ready=performance.now();
        const section=url.searchParams.get('section');let result;
        if(['summary','details'].includes(section))result=await nativeDashboardData(user,section);
        else{
          const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
          const report=await nativeDashboardReportState(state,user,section,url.searchParams.get('from')||today.slice(0,7)+'-01',url.searchParams.get('to')||today);
          c.db.close();c.db=memory(report);
          const response=await crm.GET(new Request('https://'+req.headers.host+req.url,{headers:req.headers}));
          res.statusCode=response.status;result=await response.json();
        }
        res.statusCode=res.statusCode||200;res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','private, no-store');
        res.setHeader('Server-Timing',`load;dur=${(ready-started).toFixed(1)},route;dur=${(performance.now()-ready).toFixed(1)},datastore;dur=${(c.queryMs||0).toFixed(1)}`);res.setHeader('X-OHO-Query-Count',String(c.queryCount||0));res.setHeader('X-OHO-Storage','native-dashboard');
        console.info(JSON.stringify({event:'crm_latency',mode:'dashboard',section,totalMs:Math.round(performance.now()-started),datastoreRequests:c.queryCount||0}));res.end(JSON.stringify(result));return;
        }catch(e){c.db?.close();c.db=undefined;c.direct=false;if(e.status!==428)throw e;}
      }
      // Authentication mutates password/session settings and must be committed atomically.
      // Direct/native mode is reserved for isolated CRM record mutations.
      const duplicateLeadPhone=req.method==='POST'&&input?.kind==='record'&&input?.module==='enquiries'&&input?.operation==='create'?await hasLeadPhoneMatch(input):false;
      const simple=bootstrap||history||page||webhook||path.endsWith('/api/crm')&&(req.method==='GET'&&url.searchParams.get('id')||req.method==='POST'&&['note','voice-call','lead-view'].includes(input?.kind)||req.method==='POST'&&(directRecordEligible(input,duplicateLeadPhone)||directActionEligible(input)));
      let working;
      if(page||home)try{
        const state=await metadata();c.db=memory(state);c.direct=true;c.nativeRegistry=new Map();
        const user=await context();
        if(page&&url.searchParams.get('module')!=='followups'&&!hasPermission(user.permissions,url.searchParams.get('module'),'view'))throw Object.assign(new Error('Your profile does not allow this action.'),{status:403});
        const ownerWhere=page&&url.searchParams.get('search')?.trim()?'1=1':pageOwnerWhere(url.searchParams,user.me.id,user.members.filter(member=>visibleOwner(user.me,member,user.roles)).map(member=>member.id),quote);
        working=home?await nativeHomeState(state,user,url.searchParams):url.searchParams.get('module')==='followups'?await nativeFollowupWorkingState(state,user,url.searchParams):await nativePageWorkingState(url.searchParams.get('module'),state,ownerWhere,url.searchParams.get('search')||'',url.searchParams);
        c.db.close();c.db=undefined;c.direct=false;
      }catch(e){c.db?.close();c.db=undefined;c.direct=false;if(e.status!==428)throw e;}
      else if(simple)try{working=await nativeWorkingState(webhook?{id:url.searchParams.get('leadId'),module:'enquiries',operation:'edit'}:input||{id:history||url.searchParams.get('id'),module:url.searchParams.get('recordModule'),operation:bootstrap?'bootstrap':history?'history':'read'},bootstrap||path.endsWith('/api/identity'));}catch(e){if(e.status!==428)throw e;}
      if(working){c.db=memory(working.state);c.direct=true;c.nativeRegistry=working.registry;c.nativePageInfo=working.pageInfo;c.revision=0;}
      else{await acquire();const commit=await latest();if(!commit)throw new Error('CRM migration has not completed.');const loaded=await loadDatabase(commit);c.db=loaded.db;c.revision=loaded.revision;const now=Date.now(),stale=!loaded.nativeMergedAt||now-loaded.nativeMergedAt>15000;if(stale){await mergeNativeRecords(c.db,commit.CommittedAt,req.method==='POST');loaded.nativeMergedAt=now;}if(req.method==='POST')await recoverNativeLeases(c.db);}

      ready=performance.now();c.queueMs=Math.round(queued);c.loadMs=Math.round(ready-started-queued);
      if(path.endsWith('/api/health')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({backend:'Zoho Catalyst',revision:c.revision,records:c.db.prepare('SELECT COUNT(*) AS count FROM records').get().count}));return;}
      if(path.endsWith('/api/documents')){let bytes;if(req.method==='POST'){if(Buffer.isBuffer(req.body))bytes=req.body;else{const parts=[];let size=0;for await(const part of req){size+=part.length;if(size>5*1024*1024)throw Object.assign(new Error('Choose a document up to 5 MB.'),{status:413});parts.push(part);}bytes=Buffer.concat(parts);}c.upload={bytes:bytes.length,contentType:req.headers['content-type']};}const response=await documents(req,new URL(req.url,'https://'+req.headers.host),bytes);res.statusCode=response.status;for(const[k,v]of response.headers)res.setHeader(k,v);res.end(Buffer.from(await response.arrayBuffer()));return;}

      const request=new Request('https://'+req.headers.host+req.url,{method:req.method,headers:req.headers,body});
      const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
      configurePasswordResetEmailSender(async message=>{
        const from=process.env.OHO_RESET_FROM_EMAIL||'krishnakumar@ohosolutions.in';
        await c.app.email().sendMail({from_email:from,to_email:message.to,display_name:'OHO Solutions CRM',subject:'Reset your OHO CRM password',html_mode:true,content:`<p>Hello ${escapeHtml(message.name)},</p><p>Use the secure link below to reset your OHO CRM password.</p><p><a href="${escapeHtml(message.url)}">Reset CRM password</a></p><p>This one-time link expires in ${message.expiresMinutes} minutes. If you did not request this, you can ignore this email.</p>`});
      });
      let response;
      if(webhook)response=await crm.SARVAM_WEBHOOK(request);
      else if(path.endsWith('/api/identity'))response=req.method==='DELETE'?await identity.DELETE(request):await identity.POST(request);
      else if(path.endsWith('/api/crm'))response=req.method==='POST'?await crm.POST(request):await crm.GET(request);
      else response=Response.json({error:'Not found'},{status:404});
      if(path.endsWith('/api/identity'))await syncAuthenticationSettings(c.db);
      if(path.endsWith('/api/crm')&&input?.kind==='user'&&input?.operation==='reset-password'&&response.ok)await syncAuthenticationSettings(c.db);
      if(req.method==='POST'&&path.endsWith('/api/crm')&&response.ok&&c.changedRecordIds&&['record','transition','stage-override','followup','convert','note','voice-call'].includes(input?.kind)){const reply=await response.json();response=Response.json({...reply,changes:await crm.changedRecords([...c.changedRecordIds])},{headers:{'Cache-Control':'no-store'}});}
      res.statusCode=response.status;for(const[k,v]of response.headers)res.setHeader(k,v);res.setHeader('X-OHO-Backend','Catalyst');res.setHeader('X-OHO-Revision',c.direct?'native':String(c.revision));res.setHeader('X-OHO-Storage',c.direct?'native-record':'transaction');
      res.setHeader('Server-Timing',`queue;dur=${queued.toFixed(1)},load;dur=${(ready-started-queued).toFixed(1)},route;dur=${(performance.now()-ready).toFixed(1)}`);
      res.setHeader('X-OHO-Query-Count',String(c.queryCount||0));
      if(performance.now()-started>1000)console.info(JSON.stringify({event:'crm_latency',mode:url.searchParams.get('mode'),module:url.searchParams.get('module'),totalMs:Math.round(performance.now()-started),queueMs:Math.round(queued),loadMs:Math.round(ready-started-queued),datastoreRequests:c.queryCount||0}));
      const payload=Buffer.from(await response.text());if(payload.length>50000&&String(req.headers['accept-encoding']||'').includes('gzip')){res.setHeader('Content-Encoding','gzip');res.setHeader('Vary','Accept-Encoding');res.end(gzipSync(payload));}else res.end(payload);
    }catch(e){c.failure=e;res.statusCode=e.status||503;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:e.status?e.message:'Catalyst backend unavailable. Please retry shortly.',referenceId:c.requestId} ));}
    finally{if(!['GET','HEAD'].includes(req.method))invalidateReads();if(c.direct){c.db?.close();if(c.changedRecordIds&&cached)cached.nativeMergedAt=0;}if(cached&&c.db===cached.db)cached.revision=c.revision;release?.();}
  });
}
