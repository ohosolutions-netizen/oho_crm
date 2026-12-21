import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
async function load(path){const output=await build({entryPoints:[path],write:false,bundle:true,format:'esm',platform:'node'});return import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'));}
const {optimisticRecord,rollbackRecord}=await load('lib/optimistic-record.ts');
const {ClientCache,retainRecords}=await load('lib/client-cache.ts');
const record={id:'lead',module:'enquiries',ownerId:'me',companyId:null,title:'Lead',data:{status:'New Lead'},updatedAt:'unchanged'};
test('stage previews are immutable and roll back only their own pending mutation',()=>{
  const preview=optimisticRecord(record,{kind:'transition',operation:'edit',targetStage:'Connected',data:{stageNote:'Called'}},'pending');
  assert.equal(preview.data.status,'Connected');assert.equal(record.data.status,'New Lead');assert.equal(preview.updatedAt,record.updatedAt);
  assert.equal(rollbackRecord(preview,record,'pending'),record);
  const newer={...preview,data:{...preview.data,__pendingToken:'other'}};assert.equal(rollbackRecord(newer,record,'pending'),newer);
});
test('money, receipts, acceptance, conversion and ownership changes await server confirmation',()=>{
  for(const kind of ['payment-receipt','payment-plan','convert'])assert.equal(optimisticRecord(record,{kind,operation:'edit',data:{}},'pending'),null);
  assert.equal(optimisticRecord({...record,module:'opportunities'},{kind:'transition',operation:'edit',targetStage:'Accepted',data:{}},'pending'),null);
  assert.equal(optimisticRecord(record,{kind:'record',operation:'edit',ownerId:'peer',data:{}},'pending'),null);
  assert.equal(optimisticRecord(record,{kind:'record',operation:'edit',data:{amount:'20000'}},'pending'),null);
});
test('browser cache expires and evicts without persisting data',()=>{
  const original=Date.now;let now=0;Date.now=()=>now;
  try{const cache=new ClientCache(2,1000,10000);cache.set('me:leads:0',{id:1});assert.equal(cache.get('me:leads:0').fresh,true);now=6000;assert.equal(cache.get('me:leads:0').fresh,false);cache.set('me:leads:1',{id:2});cache.set('me:leads:2',{id:3});assert.equal(cache.get('me:leads:0'),undefined);now=20000;assert.equal(cache.get('me:leads:1'),undefined);cache.clear();assert.equal(cache.get('me:leads:2'),undefined);}finally{Date.now=original;}
});
test('browsing many pages bounds the record store and preserves pending writes',()=>{
  let values=[];for(let page=0;page<100;page++)values=retainRecords(Array.from({length:10},(_,i)=>({...record,id:'lead-'+(page*10+i)})),values);
  assert.equal(values.length,300);
  const pending={...record,id:'pending',data:{__pendingToken:'waiting'}};
  values=retainRecords([{...record,id:'new'}],[pending,...values]);assert.ok(values.some(row=>row.id==='pending'));
  const updated={...record,id:'new',title:'Updated'};assert.equal(retainRecords([updated],values).find(row=>row.id==='new').title,'Updated');
});
