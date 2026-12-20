import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';import {resolve} from 'node:path';import {mkdir} from 'node:fs/promises';
await mkdir('.sites-runtime',{recursive:true});await build({entryPoints:['tests/support/workspace-entry.mjs'],outfile:'.sites-runtime/workspace-query-tests.bundle.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'memory-test',setup(b){b.onResolve({filter:/^\.\/server$/},()=>({path:resolve('tests/support/workspace-server.mjs')}));}}]});
const {install,recordPage,dashboardSQL,adminActivitySQL,userAnalyticsSQL,conversionSQL,timingSQL,fullPermissions,followUpDate,dueSQL}=await import('../.sites-runtime/workspace-query-tests.bundle.mjs');

const db=new DatabaseSync(':memory:');db.exec(await readFile('drizzle/0000_damp_adam_warlock.sql','utf8'));db.exec('PRAGMA foreign_keys=OFF');install(db);
const roles=[{id:'admin',name:'Admin',parentId:null,sharePeers:0},{id:'executive',name:'Executive',parentId:'admin',sharePeers:0}],members=[{id:'owner',roleId:'executive',profileId:'standard',active:1},{id:'peer',roleId:'executive',profileId:'standard',active:1},{id:'inactive',roleId:'executive',profileId:'standard',active:0},{id:'admin',roleId:'admin',profileId:'administrator',active:1}],c={me:members[0],members,roles,permissions:fullPermissions()};
db.prepare('INSERT INTO roles (id,name,parent_id) VALUES (?,?,?)').run('admin','Admin',null);db.prepare('INSERT INTO roles (id,name,parent_id) VALUES (?,?,?)').run('executive','Executive','admin');db.prepare('INSERT INTO profiles (id,name,permissions) VALUES (?,?,?)').run('standard','Standard','{}');db.prepare('INSERT INTO profiles (id,name,permissions) VALUES (?,?,?)').run('administrator','Administrator','{}');for(const member of members)db.prepare('INSERT INTO users (id,email,name,role_id,profile_id,active) VALUES (?,?,?,?,?,?)').run(member.id,member.id+'@example.com',member.id,member.roleId,member.profileId,member.active);
const add=(id,module,owner,data,created='2026-10-01T00:00:00Z',company=null)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?,?,?)').run(id,module,id,owner,company,JSON.stringify(data),created,created);
for(let i=0;i<121;i++)add('lead-'+String(i).padStart(3,'0'),'enquiries','owner',{status:i===0?'Converted':'New Lead',phone:'123',source:'Meta Ads',companyName:'Example',convertedOpportunityId:i===0?'deal':''});
add('hidden','enquiries','peer',{status:'New Lead',phone:'999'});add('deal','opportunities','owner',{stage:'Accepted',enquiryId:'lead-000',amount:'500',currency:'AED'});add('hidden-deal','opportunities','peer',{stage:'Negotiation',amount:'999999',currency:'INR'});
add('late','activities','owner',{status:'Scheduled',dueDate:'2020-01-01',enquiryId:'lead-001'});add('finished','activities','owner',{status:'Completed',dueDate:'2020-01-01'});
const p=new URLSearchParams({module:'enquiries',page:'0',pageSize:'50',criteria:JSON.stringify({view:'Active Leads'})});const first=await recordPage(c,p);assert.equal(first.total,120);assert.equal(first.records.length,50);assert.ok(!first.records.some(r=>r.id==='hidden'));p.set('page','1');const second=await recordPage(c,p);assert.ok(!second.records.some(r=>first.records.some(f=>f.id===r.id)));p.set('page','2');assert.equal((await recordPage(c,p)).records.length,20);
p.set('page','0');p.set('owner','mine');assert.equal((await recordPage(c,p)).total,120);p.set('owner','peer');await assert.rejects(recordPage(c,p),e=>e.status===403);p.set('owner','all');
p.set('owner','unassigned');assert.equal((await recordPage(c,p)).total,0);add('inactive-owner-lead','enquiries','inactive',{status:'New Lead',phone:'555'});const adminContext={...c,me:members.find(member=>member.id==='admin')};assert.equal((await recordPage(adminContext,p)).total,0);add('blank-owner-lead','enquiries','',{status:'New Lead',phone:'556'});assert.equal((await recordPage(adminContext,p)).total,1);p.set('owner','all');
p.set('page','0');p.set('search',"' OR 1=1 --");assert.equal((await recordPage(c,p)).total,0);p.set('search','lead-120');assert.equal((await recordPage(c,p)).total,1);
const funnel=await conversionSQL(c,'2026-10-01','2026-10-31');assert.equal(funnel[0].count,121);assert.equal(funnel.at(-1).count,1);assert.equal(funnel[5].count,1);
const dash=await dashboardSQL(c,'2026-10-01','2026-10-31');assert.equal(dash.counts.filter(r=>r.module==='enquiries').reduce((n,r)=>n+r.count,0),121);assert.equal(dash.followupCounts.find(r=>r.label==='Overdue').count,1);assert.ok(!dash.pipelineValue.includes('999999'));
for(const r of db.prepare('SELECT * FROM records').all()){const expected=followUpDate({module:r.module,data:JSON.parse(r.data)});assert.equal(db.prepare('SELECT '+dueSQL()+' AS due FROM records r WHERE id=?').get(r.id).due,expected);}
const insertAudit=db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?)');insertAudit.run('e1','owner','transition','record:lead-001',JSON.stringify({fromStage:'New Lead',toStage:'Not Contacted'}),'2026-10-05T05:00:00Z');insertAudit.run('e2','peer','transition','record:hidden',JSON.stringify({fromStage:'New Lead',toStage:'Not Contacted'}),'2026-10-06T05:00:00Z');const timing=await timingSQL(c,'2026-10-01','2026-10-31');assert.equal(timing.rows[0].count,1);assert.ok(Math.abs(timing.rows[0].current-(4*24+5)*3600000)<1);
const noAccess={...c,permissions:{}};assert.equal((await dashboardSQL(noAccess,'2026-10-01','2026-10-31')).counts.length,0);await assert.rejects(recordPage(noAccess,new URLSearchParams({module:'enquiries'})),e=>e.status===403);
add('task-closed','activities','owner',{type:'Task',status:'Completed'});add('task-meeting','activities','owner',{type:'Online meeting',status:'Completed'});
insertAudit.run('admin-lead-1','owner','edit','record:lead-001',JSON.stringify({before:{data:{status:'New Lead'}},after:{data:{status:'Not Contacted'}}}),'2026-10-08T03:00:00Z');
insertAudit.run('admin-lead-2','owner','note','record:lead-001',JSON.stringify({}),'2026-10-08T04:00:00Z');
insertAudit.run('admin-lead-peer','peer','edit','record:hidden',JSON.stringify({before:{data:{status:'New Lead'}},after:{data:{status:'Not Contacted'}}}),'2026-10-08T04:30:00Z');
insertAudit.run('admin-deal-1','owner','transition','record:deal',JSON.stringify({fromStage:'Negotiation',toStage:'Accepted'}),'2026-10-08T05:00:00Z');
insertAudit.run('admin-task-1','owner','edit','record:task-closed',JSON.stringify({before:{data:{type:'Task',status:'Scheduled'}},after:{data:{type:'Task',status:'Completed'}}}),'2026-10-08T06:00:00Z');
insertAudit.run('admin-task-duplicate','owner','followup','record:task-closed',JSON.stringify({before:{type:'Task',status:'Scheduled'},after:{type:'Task',status:'Completed'}}),'2026-10-08T07:00:00Z');
insertAudit.run('admin-meeting','owner','edit','record:task-meeting',JSON.stringify({before:{data:{type:'Online meeting',status:'Scheduled'}},after:{data:{type:'Online meeting',status:'Completed'}}}),'2026-10-08T08:00:00Z');
add('lead-owner-only','enquiries','peer',{status:'New Lead',phone:'777'});
insertAudit.run('admin-owner-only','owner','edit','record:lead-owner-only',JSON.stringify({reason:'Bulk owner update',before:{ownerId:'owner',ownerName:'Owner',data:{}},after:{ownerId:'peer',ownerName:'Peer',data:{}}}),'2026-10-08T08:30:00Z');
insertAudit.run('admin-export-1','admin','export','admin-dashboard',JSON.stringify({scope:'Admin activity report',format:'PDF'}),'2026-10-08T09:00:00Z');
const adminActivity=await adminActivitySQL(c,'2026-10-08');assert.equal(adminActivity.tasksClosed,1);assert.equal(adminActivity.leadsModified,2);assert.equal(adminActivity.dealsModified,1);assert.equal(adminActivity.report.length,4);assert.equal(adminActivity.exportHistory.length,1);assert.equal(adminActivity.exportHistory[0].format,'PDF');const ownerActivity=await adminActivitySQL(c,'2026-10-08','owner');assert.equal(ownerActivity.leadsModified,1);assert.ok(ownerActivity.report.every(row=>row.modifiedById==='owner'));await assert.rejects(adminActivitySQL(noAccess,'2026-10-08'),e=>e.status===403);await assert.rejects(adminActivitySQL(c,'not-a-date'),e=>e.status===400);await assert.rejects(adminActivitySQL(c,'2026-10-08','missing-user'),e=>e.status===400);
add('company-a','companies','owner',{status:'Prospect'});db.prepare("UPDATE records SET company_id=?,data=json_set(data,'$.companyName','') WHERE id=?").run('company-a','lead-120');const companyFilter=new URLSearchParams({module:'enquiries',criteria:JSON.stringify({company:'company-a',view:'All Leads'})});assert.equal((await recordPage(c,companyFilter)).total,1);companyFilter.set('search','company-a');assert.equal((await recordPage(c,companyFilter)).total,1);
add('company-global','companies','peer',{status:'Prospect'});const globalCompanyLookup=new URLSearchParams({mode:'lookup',module:'companies',globalCompanies:'1',search:'company-global'});assert.equal((await recordPage(c,globalCompanyLookup)).total,1);const scopedCompanyLookup=new URLSearchParams({mode:'lookup',module:'companies',search:'company-global'});assert.equal((await recordPage(c,scopedCompanyLookup)).total,0);
console.log('SQL paging, search, permissions, admin activity, full-dataset totals, funnel, timing and follow-up parity passed');

// Analytics counts actions by actor, while conversion cohorts use current owner.
insertAudit.run('analytics-midnight','owner','note','record:lead-001','{}','2026-10-08T18:30:00Z');
insertAudit.run('analytics-before-midnight','owner','note','record:lead-001','{}','2026-10-08T18:29:59Z');
const analytics=await userAnalyticsSQL(adminContext,'2026-10-08','2026-10-09','owner');
assert.equal(analytics.activity.filter(row=>row.date==='2026-10-08').reduce((sum,row)=>sum+row.count,0),8);
assert.equal(analytics.activity.filter(row=>row.date==='2026-10-09').reduce((sum,row)=>sum+row.count,0),1);
assert.equal(analytics.activity.find(row=>row.date==='2026-10-08'&&row.module==='enquiries'&&row.action==='edit').count,2);
assert.equal(analytics.funnel[0].count,0); // No leads created in this two-day window.
const ownerFunnel=await userAnalyticsSQL(adminContext,'2026-10-01','2026-10-31','owner');
assert.equal(ownerFunnel.funnel[0].count,121);
assert.equal(ownerFunnel.funnel.at(-1).count,1);
await assert.rejects(userAnalyticsSQL(noAccess,'2026-10-01','2026-10-31','owner'),e=>e.status===403);
await assert.rejects(userAnalyticsSQL(c,'2026-10-01','2026-10-31','peer'),e=>e.status===403);
await assert.rejects(userAnalyticsSQL(adminContext,'2026-10-01','2026-10-31','inactive'),e=>e.status===400);
await assert.rejects(userAnalyticsSQL(adminContext,'2026-10-31','2026-10-01','owner'),e=>e.status===400);
await assert.rejects(userAnalyticsSQL(adminContext,'2024-01-01','2026-10-01','owner'),e=>e.status===400);
// A linked opportunity transferred to a different owner still counts for the lead's owner.
db.prepare('UPDATE records SET owner_id=? WHERE id=?').run('peer','deal');
assert.equal((await userAnalyticsSQL(adminContext,'2026-10-01','2026-10-31','owner')).funnel.at(-1).count,1);
db.prepare('UPDATE records SET owner_id=? WHERE id=?').run('owner','deal');
console.log('User analytics owner cohorts, actor counts, IST boundaries and authorization passed');
insertAudit.run('analytics-inactive','inactive','note','record:lead-001','{}','2026-10-08T12:00:00Z');
const allAnalytics=await userAnalyticsSQL(adminContext,'2026-10-08','2026-10-09','all');
assert.equal(allAnalytics.activity.reduce((sum,row)=>sum+row.count,0),10);
const allFunnel=await userAnalyticsSQL(adminContext,'2026-10-01','2026-10-31','all');
assert.equal(allFunnel.funnel[0].count,123); // Excludes inactive and unassigned owners.
assert.equal(allFunnel.funnel.at(-1).count,1);
const scopedAll=await userAnalyticsSQL(c,'2026-10-08','2026-10-09','all');
assert.equal(scopedAll.activity.reduce((sum,row)=>sum+row.count,0),9); // No peer activity.
assert.equal((await userAnalyticsSQL(c,'2026-10-01','2026-10-31','all')).funnel[0].count,121);
await assert.rejects(userAnalyticsSQL(noAccess,'2026-10-01','2026-10-31','all'),e=>e.status===403);
console.log('All-active-user analytics excludes inactive users and respects hierarchy');

add('legacy-lost','opportunities','owner',{stage:'Closed lost',enquiryId:'lead-002'});const legacy=await conversionSQL(c,'2026-10-01','2026-10-31');assert.equal(legacy[4].count,2);assert.equal(legacy[5].count,2);assert.ok(legacy.every((r,i)=>i===0||r.count<=legacy[i-1].count));
