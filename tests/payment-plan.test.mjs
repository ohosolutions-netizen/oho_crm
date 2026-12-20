import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
await mkdir('.sites-runtime',{recursive:true});
await build({entryPoints:['tests/support/payment-entry.mjs'],outfile:'.sites-runtime/payment-tests.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'test-database',setup(b){b.onResolve({filter:/^\.\/server$/},()=>({path:resolve('tests/support/workspace-server.mjs')}));}}]});
const {install,allRecords,beforeBatch,fullPermissions,indiaToday,followUpDate,schedule,cents,receipts,savePaymentPlan,paymentPlanDetails,recordPayment,collectionsReport,dashboardSQL}=await import('../.sites-runtime/payment-tests.mjs');
const db=new DatabaseSync(':memory:');db.exec(await readFile('drizzle/0000_damp_adam_warlock.sql','utf8'));db.exec('PRAGMA foreign_keys=OFF');install(db);
const roles=[{id:'admin',name:'Admin',parentId:null,sharePeers:0},{id:'sales',name:'Sales',parentId:'admin',sharePeers:0}];
const members=[{id:'admin',name:'Admin',roleId:'admin',active:1},{id:'owner',name:'Salesperson',roleId:'sales',active:1},{id:'peer',name:'Other salesperson',roleId:'sales',active:1}];
const c={me:members[0],members,roles,permissions:fullPermissions()};
for(const member of members)db.prepare('INSERT INTO users (id,email,name,role_id,profile_id,active) VALUES (?,?,?,?,?,1)').run(member.id,member.id+'@example.com',member.name,member.roleId,'administrator');
const add=(id,owner,stage='Accepted')=>db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?,?,?)').run(id,'opportunities',id,owner,null,JSON.stringify({stage,amount:'99999',currency:'INR'}),'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
add('won','owner');add('other-won','peer');add('open','owner','Negotiation');
const get=async id=>(await allRecords('id=?',[id]))[0];
const planInput=async(id,extra={})=>({id,expectedUpdatedAt:(await get(id)).updatedAt,startMonth:'2090-01',endMonth:'2090-03',day:20,amount:'20000',...extra});
assert.equal(cents('0.10')+cents('0.20'),30);
assert.throws(()=>cents('NaN'));assert.throws(()=>cents('-2'));assert.throws(()=>cents('1.001'));
assert.deepEqual(schedule({startMonth:'2028-01',endMonth:'2028-03',day:31,amount:'1',currency:'INR'}).map(row=>row.dueDate),['2028-01-31','2028-02-29','2028-03-31']);
assert.throws(()=>schedule({startMonth:'2090-02',endMonth:'2090-01',day:20,amount:'1',currency:'INR'}));
assert.throws(()=>schedule({startMonth:'2090-01',endMonth:'2100-12',day:20,amount:'1',currency:'INR'}));
await assert.rejects(savePaymentPlan(c,await planInput('open')),e=>e.status===400);
await assert.rejects(savePaymentPlan({...c,permissions:{}},await planInput('won')),e=>e.status===403);
const ownerContext={...c,me:members[1]};
await assert.rejects(savePaymentPlan(ownerContext,await planInput('other-won')),e=>e.status===403);
await savePaymentPlan(c,await planInput('won'));
let details=await paymentPlanDetails(c,'won');assert.equal(details.installments.length,3);assert.ok(details.installments.every(row=>row.data.status==='Unpaid'&&row.data.paidAmount==='0.00'));
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM records WHERE module='opportunities'").get().n,3);
const invoice=details.installments[0], today=indiaToday();assert.equal(followUpDate(invoice),'2090-01-20');
const payment={id:invoice.id,operation:'receive',expectedUpdatedAt:invoice.updatedAt,receiptId:crypto.randomUUID(),amount:'5000',receivedDate:today,recordedBy:'peer'};
await recordPayment(c,payment);
await recordPayment(c,payment); // Retry must not duplicate the receipt or the credit.
let paid=await get(invoice.id);assert.equal(paid.data.paidAmount,'5000.00');assert.equal(paid.data.status,'Part paid');assert.equal(receipts(paid.data).length,1);assert.equal(receipts(paid.data)[0].recordedBy,'admin');
await assert.rejects(recordPayment(c,{...payment,receiptId:crypto.randomUUID()}),e=>e.status===409);
await assert.rejects(recordPayment(c,{...payment,expectedUpdatedAt:paid.updatedAt,receiptId:crypto.randomUUID(),amount:'99999'}),e=>e.status===400);
await assert.rejects(recordPayment(c,{...payment,expectedUpdatedAt:paid.updatedAt,receiptId:crypto.randomUUID(),receivedDate:'2099-01-01'}),e=>e.status===400);
let report=await collectionsReport(c,today,today);assert.equal(report.recorders[0].userId,'admin');assert.equal(report.recorders[0].amount,'5000.00');
assert.equal((await collectionsReport(ownerContext,today,today)).recorders.length,0); // Deal owner does not get recorder's credit.
await savePaymentPlan(c,await planInput('won',{amount:'30000',endMonth:'2090-02',day:25}));
details=await paymentPlanDetails(c,'won');
assert.equal(details.installments.find(row=>row.id===invoice.id).data.amount,'20000.00'); // Receipt-bearing installment locked.
assert.equal(details.installments.find(row=>row.data.paymentMonth==='2090-02').data.amount,'30000.00');
assert.equal(details.installments.find(row=>row.data.paymentMonth==='2090-02').data.dueDate,'2090-02-25');
assert.equal(details.installments.find(row=>row.data.paymentMonth==='2090-03').data.status,'Cancelled');
report=await collectionsReport(c,'2090-01-01','2090-03-31');assert.equal(report.pendingCount,2);assert.equal(report.pending[0].data.paidAmount,'5000.00');
const full={...payment,receiptId:crypto.randomUUID(),expectedUpdatedAt:paid.updatedAt,amount:'15000'};
await recordPayment(c,full);paid=await get(invoice.id);assert.equal(paid.data.status,'Paid');assert.equal(followUpDate(paid),'');
const denied={...ownerContext,permissions:{...fullPermissions(),administration:{view:false,edit:false}}};
await assert.rejects(recordPayment(denied,{id:paid.id,operation:'reverse',expectedUpdatedAt:paid.updatedAt,receiptId:full.receiptId,reason:'Correction'}),e=>e.status===403);
await recordPayment(c,{id:paid.id,operation:'reverse',expectedUpdatedAt:paid.updatedAt,receiptId:full.receiptId,reason:'Incorrect receipt entry'});
paid=await get(invoice.id);assert.equal(paid.data.paidAmount,'5000.00');assert.equal(paid.data.status,'Part paid');assert.equal(receipts(paid.data).length,2);assert.ok(receipts(paid.data)[1].reversedAt);
assert.equal((await collectionsReport(c,today,today)).recorders[0].amount,'5000.00');
assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit WHERE actor_id='admin' AND target=?").get('record:'+paid.id).n>=4);
// Backdated original plans are allowed; future edits must preserve all past dues.
await savePaymentPlan(c,await planInput('other-won',{startMonth:'2001-01',endMonth:'2001-02'}));
await savePaymentPlan(c,await planInput('other-won',{startMonth:'2001-01',endMonth:'2001-02',amount:'30000'}));
assert.ok((await paymentPlanDetails(c,'other-won')).installments.every(row=>row.data.amount==='20000.00'));
assert.equal((await dashboardSQL(c,today,today)).pipelineValue.includes('99,999'),true); // Won plans never inflate opportunity pipeline.
// A competing write can have the same timestamp. Its token must not authorize stale child writes.
add('race','owner');
const priorAuditCount=db.prepare('SELECT COUNT(*) AS n FROM audit').get().n;
beforeBatch(statements=>db.prepare("UPDATE records SET updated_at=?,data=json_set(data,'$.paymentMutationId','other-writer') WHERE id='race'").run(statements[0].args[1]));
await assert.rejects(savePaymentPlan(c,await planInput('race')),e=>e.status===409);
assert.equal((await paymentPlanDetails(c,'race')).installments.length,0);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit').get().n,priorAuditCount);
console.log('Payment schedule generation, month ends, ownership, actor credit, idempotency, partial payment, reversals, editing and pipeline separation passed');
