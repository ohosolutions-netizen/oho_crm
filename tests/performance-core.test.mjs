import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {DatabaseSync} from 'node:sqlite';
import {ReadCache} from '../catalyst/read-cache.mjs';
import {concurrencyLimit} from '../catalyst/concurrency.mjs';
import {nativePagePlan} from '../catalyst/native-page-plan.mjs';
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
test('read cache bounds memory, coalesces reads, clones values and invalidates in-flight results',async()=>{
  let now=0,calls=0;const cache=new ReadCache({now:()=>now,ttl:10,maxEntries:2,maxBytes:100});
  const load=async()=>{calls++;return {value:1};};
  const values=await Promise.all([cache.get('one',load),cache.get('one',load)]);assert.equal(calls,1);values[0].value=7;
  assert.equal((await cache.get('one',load)).value,1);now=11;await cache.get('one',load);assert.equal(calls,2);
  let release;const pending=cache.get('two',()=>new Promise(resolve=>{release=resolve;}));await Promise.resolve();cache.clear();release({value:2});await pending;assert.equal(cache.entries.size,0);
  await cache.get('large',()=>({text:'x'.repeat(200)}));assert.equal(cache.entries.size,0);
});
test('database concurrency is bounded and recovers after failed queries',async()=>{
  const run=concurrencyLimit(3);let active=0,maximum=0;
  await Promise.allSettled(Array.from({length:20},(_,i)=>run(async()=>{active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,1));active--;if(i===3)throw Error('expected');})));
  assert.equal(maximum,3);assert.equal(await run(()=>42),42);
});
test('unsupported native filters retain the canonical query path',()=>{
  const base=new URLSearchParams({mode:'page',module:'enquiries'});
  assert.equal(nativePagePlan('enquiries',new URLSearchParams({...Object.fromEntries(base),search:'Customer'}),'OwnerAppId=1',quote),null);
  assert.equal(nativePagePlan('enquiries',new URLSearchParams({...Object.fromEntries(base),criteria:JSON.stringify({followup:'Overdue'})}),'OwnerAppId=1',quote),null);
  assert.equal(nativePagePlan('contacts',base,'OwnerAppId=1',quote).column,null);
  assert.equal(nativePagePlan('invoices',base,'OwnerAppId=1',quote).column,'Status');
});
test('native pagination reads ten records before hydration and retains full totals and stable pages',async()=>{
  const bundled=await build({entryPoints:['catalyst/native-store.mjs'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'native-fixture',setup(b){
    b.onResolve({filter:/^\.\/client\.mjs$/},()=>({path:'client',namespace:'fixture'}));
    b.onResolve({filter:/^\.\/projections\.mjs$/},()=>({path:'project',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='client'?`export const rows=(...args)=>globalThis.__pageFixture.rows(...args);export const query=(...args)=>globalThis.__pageFixture.query(...args);export const quote=${quote.toString()};export const first=async()=>null;export const insert=()=>{throw Error('Unexpected mutation')};export const update=insert;`:'export const project=()=>({});',loader:'js'}));
  }}]});
  const store=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE Leads(AppId TEXT,OwnerAppId TEXT,Stage TEXT,Source TEXT,ConvertedOpportunityAppId TEXT,EntityUpdatedAt TEXT,IsDeleted INT,DataJson TEXT);CREATE TABLE Enquiries(AppId TEXT,LeadAppId TEXT,IsDeleted INT,DataJson TEXT);CREATE TABLE Companies(AppId TEXT,IsDeleted INT,DataJson TEXT);');
  const put=db.prepare('INSERT INTO Leads VALUES(?,?,?,?,?,?,?,?)');
  for(let i=0;i<47;i++){const id='lead-'+String(i).padStart(3,'0'),status=i===0?'Converted':i===1?'Not qualified':i===2?'Qualified':'New Lead';const record={id,module:'enquiries',title:id,owner_id:i===46?'peer':'me',company_id:null,data:JSON.stringify({status,convertedOpportunityId:i===3?'existing-deal':''}),created_at:'2026-10-01',updated_at:'2026-10-01'};put.run(id,record.owner_id,status,'Zoho',i===3?'existing-deal':null,record.updated_at,0,JSON.stringify(record));}
  const calls=[];globalThis.__pageFixture={rows:async(table,where)=>{calls.push({table,where});return db.prepare('SELECT * FROM '+table+' WHERE '+where).all();},query:async sql=>{calls.push({sql});const table=sql.match(/FROM (\w+)/)[1];return db.prepare(sql).all().map(row=>({[table]:row}));}};
  const state=()=>({roles:[],profiles:[],users:[],records:[],settings:[],audit:[]});
  const params=new URLSearchParams({mode:'page',module:'enquiries',page:'0',pageSize:'10',criteria:JSON.stringify({view:'Active Leads'})});
  try{
    const first=await store.nativePageWorkingState('enquiries',state(),"OwnerAppId='me'",'',params);
    assert.equal(first.pageInfo.ids.length,10);assert.equal(first.pageInfo.total,43);assert.equal(first.state.records.length,10);
    assert.ok(!first.pageInfo.ids.some(id=>['lead-000','lead-001','lead-003','lead-046'].includes(id)));
    assert.ok(calls.some(call=>call.sql?.endsWith('LIMIT 0,10')));
    assert.equal(calls.find(call=>call.table==='Enquiries').where.split(',').length,10);
    params.set('page','1');const second=await store.nativePageWorkingState('enquiries',state(),"OwnerAppId='me'",'',params);
    assert.ok(second.pageInfo.ids.every(id=>!first.pageInfo.ids.includes(id)));assert.equal(second.pageInfo.total,43);
    params.set('page','4');assert.equal((await store.nativePageWorkingState('enquiries',state(),"OwnerAppId='me'",'',params)).pageInfo.ids.length,3);
    params.set('page','5');assert.equal((await store.nativePageWorkingState('enquiries',state(),"OwnerAppId='me'",'',params)).pageInfo.ids.length,0);
  }finally{delete globalThis.__pageFixture;db.close();}
});
