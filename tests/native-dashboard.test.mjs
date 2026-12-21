import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const schema=JSON.parse(await readFile('catalyst/schema.json','utf8'));
test('native dashboard totals, scoped reports and ten-item follow-up pages match canonical data',async()=>{
  const bundled=await build({stdin:{contents:"export * from './catalyst/dashboard-read.mjs';export {project} from './catalyst/projections.mjs';export {invalidateReads} from './catalyst/read-cache.mjs';export {fullPermissions} from './lib/model.ts';",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'datastore-fixture',setup(b){
    b.onResolve({filter:/^\.\/client\.mjs$/},()=>({path:'client',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export const query=sql=>globalThis.__dashboardFixture.query(sql);export const rows=(table,where)=>globalThis.__dashboardFixture.rows(table,where);export const quote=value=>"'"+String(value).replaceAll("'","''")+"'";export const first=async()=>null;export const insert=()=>{throw Error('Unexpected write')};export const update=insert;`,loader:'js'}));
    b.onLoad({filter:/[\\/]projections\.mjs$/},async args=>({contents:(await readFile(args.path,'utf8')).replace(/const schema=JSON.parse\(await readFile\([^;]+;/,`const schema=${JSON.stringify(schema)};`),loader:'js'}));
  }}]});
  const api=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  const db=new DatabaseSync(':memory:');
  for(const [table,columns]of Object.entries(schema))db.exec('CREATE TABLE '+table+'('+columns.filter(column=>column.category===2).map(column=>column.column_name+' '+(column.column_name==='IsDeleted'?'INT':'TEXT')).join(',')+')');
  const roles=[{id:'admin',parentId:null,sharePeers:0},{id:'sales',parentId:'admin',sharePeers:0}],members=[{id:'admin',name:'Admin',roleId:'admin',active:1},{id:'me',name:'Me',roleId:'sales',active:1},{id:'peer',name:'Peer',roleId:'sales',active:1}];
  const c={me:members[1],members,roles,permissions:api.fullPermissions()};
  const state={roles:[],profiles:[],users:[],records:[],audit:[],settings:[]};
  const add=(id,module,owner,data,at='2026-10-01T00:00:00Z')=>state.records.push({id,module,title:id,owner_id:owner,company_id:null,data:JSON.stringify(data),created_at:at,updated_at:at});
  add('mine','enquiries','me',{status:'Converted',convertedOpportunityId:'deal'});
  add('peer-lead','enquiries','peer',{status:'New Lead'});
  add('deal','opportunities','me',{stage:'Accepted',amount:'100',currency:'AED',enquiryId:'mine'});
  add('open','opportunities','me',{stage:'Negotiation',amount:'300',currency:'INR'});
  add('hidden','opportunities','peer',{stage:'Negotiation',amount:'999999',currency:'INR'});
  add('invoice','invoices','me',{amount:'120',paidAmount:'20',currency:'AED',status:'Part paid',dueDate:'2026-10-20'});
  add('paid','invoices','me',{amount:'100',paidAmount:'100',currency:'INR',status:'Paid',dueDate:'2026-10-20'});
  for(let i=0;i<15;i++)add('task-'+String(i).padStart(2,'0'),'activities','me',{status:'Scheduled',type:'Task',dueDate:'2026-10-20'});
  add('peer-task','activities','peer',{status:'Scheduled',type:'Task',dueDate:'2026-10-20'});
  state.audit.push({id:'convert',actor_id:'me',action:'convert',target:'lead:mine',details:'{}',created_at:'2026-10-05T05:00:00Z'});
  state.audit.push({id:'transition',actor_id:'me',action:'transition',target:'record:open',details:JSON.stringify({fromStage:'Solution planning',toStage:'Negotiation'}),created_at:'2026-10-06T05:00:00Z'});
  for(const [table,items]of Object.entries(api.project(state)))for(const item of items){const keys=Object.keys(item);db.prepare('INSERT INTO '+table+'('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')').run(...Object.values(item).map(value=>typeof value==='boolean'?Number(value):value));}
  globalThis.__dashboardFixture={query:async sql=>{const table=sql.match(/FROM (\w+)/)[1];return db.prepare(sql).all().map(row=>({[table]:row}));},rows:async(table,where)=>db.prepare('SELECT * FROM '+table+(where?' WHERE '+where:'')).all()};
  try{
    const summary=await api.nativeDashboardData(c,'summary');
    assert.equal(summary.counts.filter(row=>row.module==='enquiries').reduce((sum,row)=>sum+row.count,0),1);
    assert.ok(!summary.pipelineValue.includes('999'));assert.ok(summary.pipelineValue.includes('300'));assert.equal(summary.outstandingCount,1);assert.ok(summary.outstandingValue.includes('100'));
    const details=await api.nativeDashboardData(c,'details');assert.equal(details.followupCounts.reduce((sum,row)=>sum+row.count,0),16);assert.equal(details.followupIds.length,10);assert.ok(details.records.every(row=>row.ownerId==='me'));
    const params=new URLSearchParams({mode:'page',module:'followups',owner:'mine',filter:'All',page:'0',pageSize:'10'});
    const first=await api.nativeFollowupWorkingState(state,c,params);params.set('page','1');const last=await api.nativeFollowupWorkingState(state,c,params);
    assert.equal(first.pageInfo.total,16);assert.equal(first.pageInfo.ids.length,10);assert.equal(last.pageInfo.ids.length,6);assert.ok(last.pageInfo.ids.every(id=>!first.pageInfo.ids.includes(id)));
    const conversion=await api.nativeDashboardReportState(state,c,'conversion','2026-10-01','2026-10-31');assert.ok(conversion.records.some(row=>row.id==='mine'));assert.ok(conversion.records.some(row=>row.id==='deal'));assert.ok(!conversion.records.some(row=>row.id==='peer-lead'));
    const timing=await api.nativeDashboardReportState(state,c,'timing','2026-10-01','2026-10-31');assert.ok(timing.records.some(row=>row.id==='open'));assert.ok(timing.audit.some(row=>row.id==='transition'));
    const home=await api.nativeHomeState(state,c,new URLSearchParams({from:'2026-10-01',to:'2026-10-31'}));assert.ok(home.state.records.some(row=>row.id==='open'));assert.ok(!home.state.records.some(row=>row.id==='hidden'||row.id==='peer-task'));assert.equal(home.state.records.filter(row=>row.module==='activities').length,15);
    await assert.rejects(api.nativeDashboardReportState(state,c,'timing','invalid','2026-10-31'),error=>error.status===400);
    api.invalidateReads();const restricted=await api.nativeDashboardData({...c,permissions:{}},'summary');assert.equal(restricted.counts.length,0);
  }finally{delete globalThis.__dashboardFixture;db.close();}
});
