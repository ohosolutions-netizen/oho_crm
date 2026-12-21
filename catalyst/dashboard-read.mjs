import {query,rows,quote} from './client.mjs';
import {nativeTables,decodeRow} from './native-store.mjs';
import {pageReads} from './read-cache.mjs';
import {modules,hasPermission,visibleOwner,normalizeData,followUpDate,indiaToday} from '../lib/model.ts';
import {formatMoney} from '../lib/money.ts';
import {validDate} from '../lib/stage-rules.ts';
import {pageOwnerWhere} from './page-owner-scope.mjs';

async function pool(items,load,width=4){const output=new Array(items.length);let next=0;await Promise.all(Array.from({length:Math.min(width,items.length)},async()=>{for(;;){const index=next++;if(index>=items.length)return;output[index]=await load(items[index]);}}));return output;}
const flat=(table,data)=>data.map(row=>row[table]||row);
const stageColumn=module=>['enquiries','opportunities'].includes(module)?'Stage':module==='companies'?'Relationship':module==='contacts'?null:'Status';
const stage=(module,value)=>module==='enquiries'?({New:'New Lead',Reviewing:'Not Contacted',Contacted:'Not Contacted','Not connected':'Not Contacted',Qualified:'Discovery completed','Not qualified':'Disqualified'}[value]||value||'New Lead'):module==='opportunities'?({'New enquiry':'Solution planning',Qualification:'Solution planning',Discovery:'Solution planning',Proposal:'Proposal sent'}[value]||value||'Solution planning'):value||'';
function scope(c){const owners=c.members.filter(member=>visibleOwner(c.me,member,c.roles)).map(member=>member.id),allowed=Object.keys(modules).filter(module=>hasPermission(c.permissions,module,'view')&&nativeTables[module]);return {owners,allowed,where:owners.length?'OwnerAppId IN ('+owners.map(quote).join(',')+') AND IsDeleted=false':"AppId='__no_visible_owner__' AND IsDeleted=false"};}
function record(value){return {id:value.id,module:value.module,title:value.title,ownerId:value.owner_id,companyId:value.company_id,data:normalizeData(value.module,JSON.parse(value.data)),createdAt:value.created_at,updatedAt:value.updated_at};}
async function readRecords(table,where,total,onFrame){
  if(total===undefined){const count=flat(table,await query(`SELECT COUNT(ROWID) FROM ${table} WHERE ${where}`));total=Number(count[0]?.['COUNT(ROWID)']||0);}
  const pages=await pool(Array.from({length:Math.ceil(total/200)},(_,index)=>index),index=>query(`SELECT * FROM ${table} WHERE ${where} ORDER BY AppId ASC LIMIT ${index*200},200`));
  const values=await pool(pages.flatMap(page=>flat(table,page)),decodeRow);if(onFrame)for(const value of values)onFrame(value);
  return values.map(value=>value?.record||value).filter(value=>value?.id);
}
async function countsFor(module,where){const table=nativeTables[module],column=stageColumn(module);const data=flat(table,await query(`SELECT ${column?column+',':''}COUNT(ROWID) FROM ${table} WHERE ${where}${column?' GROUP BY '+column:''}`));const counts=new Map();for(const row of data){const label=stage(module,column?row[column]:'');counts.set(label,(counts.get(label)||0)+Number(row['COUNT(ROWID)']||0));}return [...counts].map(([stage,count])=>({module,stage,count}));}
async function companiesFor(c,records){if(!hasPermission(c.permissions,'companies','view'))return [];const ids=[...new Set(records.map(value=>value.company_id).filter(Boolean))];if(!ids.length)return [];const data=await rows('Companies','AppId IN ('+ids.map(quote).join(',')+') AND IsDeleted=false');return (await pool(data,decodeRow)).map(value=>value?.record||value).filter(value=>value?.id&&visibleOwner(c.me,c.members.find(member=>member.id===value.owner_id),c.roles)).map(record);}
async function pendingFor(s,from,to){
  const condition=s.where+' AND RecordModule IN ('+(s.allowed.length?s.allowed.map(quote).join(','):quote('__none__'))+')'+(from&&to?' AND DueDate>='+quote(from)+' AND DueDate<='+quote(to):'');
  const total=Number(flat('FollowUps',await query(`SELECT COUNT(ROWID) FROM FollowUps WHERE ${condition}`))[0]?.['COUNT(ROWID)']||0);
  const projected=(await pool(Array.from({length:Math.ceil(total/200)},(_,index)=>index),index=>query(`SELECT * FROM FollowUps WHERE ${condition} ORDER BY AppId ASC LIMIT ${index*200},200`))).flatMap(value=>flat('FollowUps',value));
  const pending=[];
  for(const item of await pool(projected,async row=>{
    let data=await decodeRow(row);
    if(!data&&nativeTables[row.RecordModule]){const source=(await rows(nativeTables[row.RecordModule],'AppId='+quote(row.RecordAppId)+' AND '+s.where))[0];if(source){const value=await decodeRow(source),r=value?.record||value;if(r?.data)data=JSON.parse(r.data);}}
    return {row,data};
  })){if(!item.data)continue;const due=followUpDate({module:item.row.RecordModule,data:item.data});if(due)pending.push({id:item.row.RecordAppId,module:item.row.RecordModule,due,time:item.data.followUpTime||item.data.dueTime||''});}
  return pending.sort((a,b)=>a.due.localeCompare(b.due)||a.id.localeCompare(b.id));
}
export async function nativeHomeState(state,c,params){
  const s=scope(c),today=indiaToday(),from=params.get('from')||today,to=params.get('to')||today;
  if(!validDate(from)||!validDate(to)||from>to)throw Object.assign(new Error('Choose a valid date range.'),{status:400});
  const mine='OwnerAppId='+quote(c.me.id)+' AND IsDeleted=false';
  const start=new Date(Date.parse(today+'T00:00:00+05:30')-86400000).toISOString(),end=new Date(Date.parse(today+'T23:59:59+05:30')+86400000).toISOString();
  const registry=new Map(),audits=new Map();
  const add=value=>{const item=value?.record||value;if(item?.id)registry.set(item.id,item);for(const audit of value?.audits||[value?.audit])if(audit?.id)audits.set(audit.id,audit);};
  const load=async(module,where,limit)=>{
    const source=limit?flat(nativeTables[module],await query(`SELECT * FROM ${nativeTables[module]} WHERE ${where} ORDER BY EntityUpdatedAt DESC,AppId ASC LIMIT 0,${limit}`)):await rows(nativeTables[module],where);
    for(const value of await pool(source,decodeRow))add(value);
  };
  await pool(['enquiries','opportunities'].filter(module=>s.allowed.includes(module)),async module=>{
    await load(module,mine+' AND EntityCreatedAt>='+quote(start)+' AND EntityCreatedAt<='+quote(end));
    await load(module,mine+(module==='enquiries'?" AND (Stage IS NULL OR Stage NOT IN ('Converted','Lead Lost','Junk Lead','Disqualified','Not qualified')) AND (ConvertedOpportunityAppId IS NULL OR ConvertedOpportunityAppId='')":" AND (Stage IS NULL OR Stage NOT IN ('Accepted','Closed lost'))"),20);
  });
  const pending=await pageReads.get(JSON.stringify(['home-pending',c.me.id,s.allowed,from,to,state.configurationRevision]),()=>pendingFor({...s,where:mine},from,to));
  const due=pending.filter(item=>item.due>=from&&item.due<=to).sort((a,b)=>a.due.localeCompare(b.due)||a.time.localeCompare(b.time)||a.id.localeCompare(b.id)).slice(0,30);
  await pool([...new Set(due.map(item=>item.module))],async module=>load(module,mine+' AND AppId IN ('+due.filter(item=>item.module===module).map(item=>quote(item.id)).join(',')+')'));
  // Today's ownership transfers are the only additional inbox candidates.
  // Read the recent audit window once instead of one query per 50 owned leads.
  const recent=await rows('AuditLog','EventTime>='+quote(start)+' AND EventTime<='+quote(end)+' AND IsDeleted=false');
  const decoded=(await pool(recent,decodeRow)).filter(value=>value?.id);
  const assignments=decoded.filter(audit=>{if(audit.action!=='edit')return false;const data=JSON.parse(audit.details);return data.after?.ownerId===c.me.id&&data.before?.ownerId!==c.me.id;}).map(audit=>audit.target.replace(/^(record|lead):/,''));
  if(assignments.length&&s.allowed.includes('enquiries'))for(let i=0;i<assignments.length;i+=100)await load('enquiries',mine+' AND AppId IN ('+assignments.slice(i,i+100).map(quote).join(',')+')');
  for(const audit of decoded)if(registry.has(audit.target.replace(/^(record|lead):/,'')))audits.set(audit.id,audit);
  const parents=[...new Set([...registry.values()].filter(item=>item.module==='activities').map(item=>{const data=JSON.parse(item.data);return data.enquiryId||data.opportunityId;}).filter(id=>id&&!registry.has(id)))];
  if(parents.length)await pool(['enquiries','opportunities'].filter(module=>s.allowed.includes(module)),module=>load(module,s.where+' AND AppId IN ('+parents.map(quote).join(',')+')'));
  const records=[...registry.values()],companies=await companiesFor(c,records);
  return {state:{...state,records:[...records,...companies.map(item=>({id:item.id,module:item.module,title:item.title,owner_id:item.ownerId,company_id:item.companyId,data:JSON.stringify(item.data),created_at:item.createdAt,updated_at:item.updatedAt}))],audit:[...audits.values()]},registry:new Map()};
}
export async function nativeFollowupWorkingState(state,c,params){
  if(params.get('search')||!['All','Overdue','Due today','Upcoming'].includes(params.get('filter')||'All'))return null;
  const s=scope(c),owner=pageOwnerWhere(params,c.me.id,s.owners,quote);
  s.where=(owner==='1=1'?'IsDeleted=false':'('+owner+') AND IsDeleted=false');
  const size=Number(params.get('pageSize')||10),page=Number(params.get('page')||0);
  if(!Number.isInteger(size)||size<1||size>100||!Number.isInteger(page)||page<0)throw Object.assign(new Error('Invalid record page.'),{status:400});
  const key=JSON.stringify(['followups',s.where,s.allowed,c.permissions,c.roles,state.configurationRevision]);
  const pending=await pageReads.get(key,()=>pendingFor(s)),today=indiaToday(),label=item=>item.due<today?'Overdue':item.due===today?'Due today':'Upcoming';
  const filter=params.get('filter')||'All',filtered=pending.filter(item=>filter==='All'||label(item)===filter),selected=filtered.slice(page*size,page*size+size);
  const data=(await pool([...new Set(selected.map(item=>item.module))],async module=>{
    const ids=selected.filter(item=>item.module===module).map(item=>item.id);return rows(nativeTables[module],'AppId IN ('+ids.map(quote).join(',')+') AND '+s.where);
  })).flat();
  const records=(await pool(data,decodeRow)).map(value=>value?.record||value).filter(value=>value?.id);
  const companies=await companiesFor(c,records);
  const rawCompanies=companies.map(value=>({id:value.id,module:value.module,title:value.title,owner_id:value.ownerId,company_id:value.companyId,data:JSON.stringify(value.data),created_at:value.createdAt,updated_at:value.updatedAt}));
  return {state:{...state,records:[...records,...rawCompanies]},registry:new Map(),pageInfo:{ids:selected.map(item=>item.id),total:filtered.length,stageCounts:[],followupCounts:['Overdue','Due today','Upcoming'].map(value=>({label:value,count:pending.filter(item=>label(item)===value).length}))}};
}

// Interactive dashboard reads do not restore a checkpoint or merge every lead.
// Each section reads only the columns/records its calculation actually needs.
export async function nativeDashboardData(c,section){
  const s=scope(c),key=JSON.stringify(['dashboard',section,c.me.id,c.permissions,c.roles,c.members.map(member=>[member.id,member.roleId,member.active])]);
  return pageReads.get(key,async()=>{
    if(section==='summary'){
      const counts=(await pool(s.allowed,module=>countsFor(module,s.where))).flat();
      const monetary=await pool(['opportunities','invoices'].filter(module=>s.allowed.includes(module)),async module=>readRecords(nativeTables[module],s.where,counts.filter(row=>row.module===module).reduce((total,row)=>total+row.count,0)));
      const pipeline=new Map(),outstanding=new Map();let outstandingCount=0;
      for(const value of monetary.flat()){
        const data=JSON.parse(value.data),currency=data.currency||'INR';
        if(value.module==='opportunities'&&!['Accepted','Closed lost'].includes(stage(value.module,data.stage)))pipeline.set(currency,(pipeline.get(currency)||0)+Number(data.amount||0));
        if(value.module==='invoices'&&data.status!=='Cancelled'){const balance=Math.max(0,Number(data.amount||0)-Number(data.paidAmount||0));outstanding.set(currency,(outstanding.get(currency)||0)+balance);if(balance>0)outstandingCount++;}
      }
      const money=values=>[...values].map(([currency,amount])=>formatMoney(amount,currency)).join(' / ')||formatMoney(0);
      return {counts,pipelineValue:money(pipeline),outstandingValue:money(outstanding),outstandingCount};
    }
    if(section==='details'){
      const pending=await pendingFor(s),count={Overdue:0,'Due today':0,Upcoming:0},today=indiaToday();
      for(const item of pending)count[item.due<today?'Overdue':item.due===today?'Due today':'Upcoming']++;
      const selected=pending.sort((a,b)=>a.due.localeCompare(b.due)||a.id.localeCompare(b.id)).slice(0,10);
      const recent=(await pool(s.allowed,async module=>flat(nativeTables[module],await query(`SELECT * FROM ${nativeTables[module]} WHERE ${s.where} ORDER BY EntityUpdatedAt DESC,AppId ASC LIMIT 0,6`)))).flat();
      const recentRecords=(await pool(recent,decodeRow)).map(value=>value?.record||value).filter(value=>value?.id).sort((a,b)=>b.updated_at.localeCompare(a.updated_at)||a.id.localeCompare(b.id)).slice(0,6);
      const dueRecords=(await pool([...new Set(selected.map(value=>value.module))],async module=>{const ids=selected.filter(value=>value.module===module).map(value=>value.id);return await rows(nativeTables[module],'AppId IN ('+ids.map(quote).join(',')+') AND '+s.where);})).flat();
      const loaded=(await pool(dueRecords,decodeRow)).map(value=>value?.record||value).filter(value=>value?.id);
      const records=[...new Map([...loaded,...recentRecords].map(value=>[value.id,value])).values()];
      return {followupCounts:Object.entries(count).map(([label,count])=>({label,count})),followupIds:selected.filter(value=>loaded.some(record=>record.id===value.id)).map(value=>value.id),recentIds:recentRecords.map(value=>value.id),records:records.map(record),relatedRecords:await companiesFor(c,records)};
    }
    throw Object.assign(new Error('Unknown dashboard section.'),{status:400});
  });
}

export async function nativeDashboardReportState(state,c,section,from,to){
  if(!validDate(from)||!validDate(to)||from>to)throw Object.assign(new Error('Choose a valid date range.'),{status:400});
  const s=scope(c),key=JSON.stringify(['dashboard-report',section,from,to,c.me.id,c.permissions,c.roles,s.owners,state.configurationRevision]);
  const value=await pageReads.get(key,async()=>{
    const registry=new Map(),audits=new Map();
    const add=value=>{if(!value)return;const record=value.record||value;if(record?.id&&typeof record.data==='string')registry.set(record.id,record);for(const audit of value.audits||[value.audit])if(audit?.id)audits.set(audit.id,audit);};
    const queryFrames=async(table,where)=>{const values=await rows(table,where);for(const frame of await pool(values,decodeRow))add(frame);};
    const chunks=values=>Array.from({length:Math.ceil(values.length/50)},(_,index)=>values.slice(index*50,index*50+50));
    const start=new Date(Date.parse(from+'T00:00:00+05:30')-86400000).toISOString();
    const end=new Date(Date.parse(to+'T23:59:59+05:30')+86400000).toISOString();
    if(section==='conversion'){
      if(s.allowed.includes('enquiries'))await readRecords('Leads',s.where+' AND EntityCreatedAt>='+quote(start)+' AND EntityCreatedAt<='+quote(end),undefined,add);
      const leads=[...registry.values()];
      if(s.allowed.includes('opportunities'))await pool(chunks(leads),async group=>{
        const ids=group.map(record=>record.id),converted=group.map(record=>JSON.parse(record.data).convertedOpportunityId).filter(Boolean);
        await queryFrames('Opportunities','('+s.where+') AND (LeadAppId IN ('+ids.map(quote).join(',')+')'+(converted.length?' OR AppId IN ('+converted.map(quote).join(',')+')':'')+')');
      });
    }else{
      const previousDay=new Date(Date.parse(from+'T00:00:00+05:30')-86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
      const previous=new Date(Date.parse(previousDay.slice(0,7)+'-01T00:00:00+05:30')-86400000).toISOString();
      const recent=await rows('AuditLog',"AuditAction IN ('transition','convert') AND EventTime>="+quote(previous)+' AND EventTime<='+quote(end)+' AND IsDeleted=false');
      const ids=[...new Set(recent.map(row=>String(row.Target||'').replace(/^(record|lead):/,'')))].filter(Boolean);
      await pool(chunks(ids),async group=>{for(const module of ['enquiries','opportunities'].filter(module=>s.allowed.includes(module)))await queryFrames(nativeTables[module],s.where+' AND AppId IN ('+group.map(quote).join(',')+')');});
    }
    await pool(chunks([...registry.keys()]),async ids=>{
      const targets=ids.flatMap(id=>['record:'+id,'lead:'+id]);
      for(const row of await rows('AuditLog',"AuditAction IN ('transition','convert') AND Target IN ("+targets.map(quote).join(',')+') AND IsDeleted=false')){const audit=await decodeRow(row);if(audit?.id)audits.set(audit.id,audit);}
    });
    return {records:[...registry.values()],audit:[...audits.values()]};
  });
  return {...state,...value};
}
