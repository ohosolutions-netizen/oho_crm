import assert from 'node:assert/strict';
import {test} from 'node:test';
import {globalSearchResult} from '../lib/record-summary.ts';
const record={id:'lead',module:'enquiries',title:'Customer lead',ownerId:'other',companyId:'company',createdAt:'2026-12-20',updatedAt:'2026-12-20',data:{status:'New Lead',phone:'private phone',email:'private email',notes:'confidential notes',amount:'1000',contactId:'contact',companyName:'Example'}};
test('global discovery outside hierarchy returns only approved summary fields',()=>{
 const result=globalSearchResult(record,false,'Owner','Example');
 assert.deepEqual(result.data,{__restricted:'1',__ownerName:'Owner',companyName:'Example',status:'New Lead',stage:''});
 assert.equal(result.companyId,null);
 for(const value of ['private phone','private email','confidential notes','contact'])assert.ok(!JSON.stringify(result).includes(value));
 assert.equal(record.data.notes,'confidential notes');
});
test('accessible global matches retain authorized record details',()=>{
 assert.equal(globalSearchResult(record,true,'Owner','Example'),record);
});
