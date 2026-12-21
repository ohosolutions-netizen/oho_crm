import {recordReadWhere} from './record-read-plan.mjs';
import {repairAuditBatch} from './audit-repair.mjs';
import {rows,insert,update,quote,query,first} from './client.mjs';
import {entities} from './delta.mjs';import {project} from './projections.mjs';
import {encodeNativePayload,decodeNativePayload} from './native-record-codec.mjs';
import {leadPhoneTail} from './direct-write-plan.mjs';
import {nativePagePlan} from './native-page-plan.mjs';
import {pageReads,ReadCache} from './read-cache.mjs';
import {concurrencyLimit} from './concurrency.mjs';
const boundedRead=concurrencyLimit(4);
const configurations=new ReadCache({ttl:15000,maxEntries:2,maxBytes:2*1024*1024});
export const nativeTables={companies:'Companies',contacts:'Contacts',enquiries:'Leads',leadEnquiries:'Enquiries',integrationErrors:'IntegrationErrors',opportunities:'Opportunities',activities:'Activities',proposals:'Proposals',invoices:'Invoices',projects:'Implementations'};
const empty=()=>Object.fromEntries(entities.map(t=>[t,[]]));const fail=(message,status=409)=>Object.assign(new Error(message),{status});
async function payload(row){if(!row.DataJson)return null;const header=JSON.parse(row.DataJson);return decodeNativePayload(row.DataJson,header.bodyRef?await rows('BackendChunks','CommitAppId='+quote(header.bodyRef)):[]);}
export const decodeRow=payload;
function includeFrameAudits(state,frame){for(const audit of frame?.audits||[frame?.audit])if(audit&&!state.audit.some(item=>item.id===audit.id))state.audit.push(audit);}
async function stored(value){const encoded=encodeNativePayload(value);for(let i=0;i<encoded.chunks.length;i+=100)await insert('BackendChunks',encoded.chunks.slice(i,i+100));return encoded.data;}
const confirmedAudits=new Set();
async function repairAudit(audit){if(!audit||confirmedAudits.has(audit.id))return;const existing=await rows('AuditLog','AppId='+quote(audit.id));if(!existing.length)await writeAudit(audit);confirmedAudits.add(audit.id);}
async function writeAudit(audit){const state=empty();state.audit=[audit];const row=project(state).AuditLog[0];row.DataJson=await stored(audit);await insert('AuditLog',[row]);confirmedAudits.add(audit.id);if(confirmedAudits.size>50000)confirmedAudits.clear();}
export async function metadata(){
  const [commit,marker,sessions]=await Promise.all([first('BackendCommits',"AppId LIKE '*:config:*'",'ORDER BY Revision DESC'),first('Settings',"SettingKey='native_configuration_revision' AND IsDeleted=false"),rows('Settings',"SettingKey LIKE 'session:*' AND IsDeleted=false")]);
  if(commit&&String(marker?.SettingValue)!==String(commit.Revision))throw fail('User configuration requires the transaction path.',428);
  const revision=String(commit?.Revision||'unversioned');
  const loadConfiguration=async()=>{
    const value={roles:[],profiles:[],users:[]};const batches=await Promise.all(['Roles','Profiles','Users'].map(table=>rows(table,'IsDeleted=false')));
    for(let i=0;i<3;i++)for(const row of batches[i]){const data=await payload(row);if(!data)throw fail('User configuration requires reconciliation.',503);value[['roles','profiles','users'][i]].push(data);}
    return value;
  };
  const configuration=commit?await configurations.get(revision,loadConfiguration):await loadConfiguration();
  const state={...empty(),...configuration,configurationRevision:revision};
  for(const row of sessions)if(row.SettingKey)state.settings.push({key:row.SettingKey,value:row.SettingValue||''});return state;
}
export async function nativePageWorkingState(module,state,ownerWhere,search='',params){
  const table=nativeTables[module];if(!table)return null;
  const plan=nativePagePlan(module,params,ownerWhere,quote);
  if(plan){
    const key=JSON.stringify([state.configurationRevision||'',module,plan.where,plan.page,plan.size]);
    const page=await pageReads.get(key,async()=>{
      const [data,groups]=await Promise.all([
        query(`SELECT * FROM ${table} WHERE ${plan.where} ORDER BY EntityUpdatedAt DESC,AppId ASC LIMIT ${plan.page*plan.size},${plan.size}`),
        query(`SELECT ${plan.column?plan.column+',':''}COUNT(ROWID) FROM ${table} WHERE ${plan.where}${plan.column?' GROUP BY '+plan.column:''}`)
      ]);
      const counts=new Map();
      for(const value of groups){const row=value[table]||value;const stage=plan.normalize(plan.column?row[plan.column]:'');counts.set(stage,(counts.get(stage)||0)+Number(row['COUNT(ROWID)']||0));}
      return {rows:data.map(value=>value[table]||value),stageCounts:[...counts].map(([stage,count])=>({stage,count}))};
    });
    const registry=new Map();
    const add=async(row,source)=>{const frame=await payload(row),record=frame?.record||frame;if(!record?.id||typeof record.data!=='string')throw fail('Invalid stored record.',503);registry.set(record.id,{row,record,frame,table:source});};
    await Promise.all(page.rows.map(row=>add(row,table)));
    const ids=[...registry.keys()];
    const companies=[...new Set([...registry.values()].map(value=>value.record.company_id).filter(Boolean))];
    await Promise.all([
      ...(module==='enquiries'&&ids.length?[(async()=>{for(const row of await rows('Enquiries','LeadAppId IN ('+ids.map(quote).join(',')+') AND IsDeleted=false'))await add(row,'Enquiries');})()]:[]),
      ...(companies.length?[(async()=>{for(const row of await rows('Companies','AppId IN ('+companies.map(quote).join(',')+') AND IsDeleted=false'))await add(row,'Companies');})()]:[])
    ]);
    state.records=[...registry.values()].map(value=>value.record);
    return {state,registry,pageInfo:{ids,page:plan.page,pageSize:plan.size,total:page.stageCounts.reduce((total,row)=>total+row.count,0),stageCounts:page.stageCounts}};
  }
  const registry=new Map();
  const add=async(row,sourceTable)=>{
    const frame=await payload(row);if(!frame)throw fail('Stored record requires reconciliation.',503);
    const record=frame.record||frame;
    if(!record?.id||typeof record.data!=='string')throw fail('Invalid stored record.',503);
    if(row.IsDeleted===true||row.IsDeleted===1||row.IsDeleted==='true')return;
    const prior=registry.get(record.id);
    if(!prior||prior.record.updated_at<=record.updated_at)registry.set(record.id,{row,record,frame,table:sourceTable});
  };
  // ZCQL rejects SQL constant predicates such as 1=1. An unrestricted
  // owner search still filters deleted rows using a real column predicate.
  let where=ownerWhere==='1=1'?'IsDeleted=false':'('+ownerWhere+') AND IsDeleted=false';
  // Numeric ID/phone searches are literal within JSON too. Keep chunked rows
  // as candidates and let recordPage apply the exact canonical predicate.
  const searchToken=/^\d+$/.test(search)?search:search.match(/[a-zA-Z0-9]{2,}/)?.[0];
  if(ownerWhere==='1=1'&&searchToken){
    const companies=await rows('Companies','Name LIKE '+quote('*'+searchToken+'*')+' AND IsDeleted=false');
    const companyMatch=module!=='companies'&&companies.length&&companies.length<=100?' OR CompanyAppId IN ('+companies.map(row=>quote(row.AppId)).join(',')+')':'';
    if(companies.length<=100)where+=' AND (DataJson LIKE '+quote('*'+searchToken+'*')+' OR DataJson LIKE '+quote('*bodyRef*')+companyMatch+')';
  }
  const candidates=params?await pageReads.get(JSON.stringify(['candidates',state.configurationRevision,module,where]),async()=>{
    const count=(await query(`SELECT COUNT(ROWID) FROM ${table} WHERE ${where}`))[0];const total=Number((count?.[table]||count)?.['COUNT(ROWID)']||0);
    return (await Promise.all(Array.from({length:Math.ceil(total/200)},(_,index)=>boundedRead(async()=>(await query(`SELECT * FROM ${table} WHERE ${where} ORDER BY AppId ASC LIMIT ${index*200},200`)).map(row=>row[table]||row))))).flat();
  }):await rows(table,where);
  await Promise.all(candidates.map(row=>boundedRead(()=>add(row,table))));
  const leadIds=module==='enquiries'?[...registry.keys()]:[];
  // Counters only need enquiries attached to the selected owner's leads.
  await Promise.all(Array.from({length:Math.ceil(leadIds.length/100)},(_,i)=>boundedRead(async()=>{for(const row of await rows('Enquiries','LeadAppId IN ('+leadIds.slice(i*100,i*100+100).map(quote).join(',')+') AND IsDeleted=false'))await add(row,'Enquiries');})));
  const companyIds=[...new Set([...registry.values()].map(value=>value.record.company_id).filter(Boolean))];
  await Promise.all(Array.from({length:Math.ceil(companyIds.length/100)},(_,i)=>boundedRead(async()=>{for(const row of await rows('Companies','AppId IN ('+companyIds.slice(i*100,i*100+100).map(quote).join(',')+') AND IsDeleted=false'))await add(row,'Companies');})));
  state.records=[...registry.values()].map(value=>value.record);
  return {state,registry};
}
export async function hasLeadPhoneMatch(body){const tail=leadPhoneTail(body);if(!tail)return false;return !!(await first('Leads','Phone LIKE '+quote('*'+tail)+' AND IsDeleted=false'));}
export async function nativeHomeWorkingState(state,ownerId,allowedModules){
  const registry=new Map();
  const add=async(row,table)=>{const frame=await payload(row),record=frame?.record||frame;if(!record?.id||typeof record.data!=='string')throw fail('Invalid stored record.',503);registry.set(record.id,{row,record,frame,table});includeFrameAudits(state,frame);};
  await Promise.all(allowedModules.map(async module=>{const table=nativeTables[module];for(const row of await rows(table,'OwnerAppId='+quote(ownerId)+' AND IsDeleted=false'))await add(row,table);}));
  const ownedIds=[...registry.keys()];
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
  const since=new Date(today+'T00:00:00+05:30').toISOString();
  for(let i=0;i<ownedIds.length;i+=50){const targets=ownedIds.slice(i,i+50).flatMap(id=>['record:'+id,'lead:'+id]);const auditRows=await rows('AuditLog','Target IN ('+targets.map(quote).join(',')+') AND EventTime>='+quote(since)+' AND IsDeleted=false');for(const audit of await Promise.all(auditRows.map(payload)))if(audit?.id&&!state.audit.some(value=>value.id===audit.id))state.audit.push(audit);}
  const parentIds=[...new Set([...registry.values()].filter(value=>value.record.module==='activities').map(value=>{const data=JSON.parse(value.record.data);return data.enquiryId||data.opportunityId;}).filter(id=>id&&!registry.has(id)))];
  for(let i=0;i<parentIds.length;i+=100)await Promise.all(['Leads','Opportunities'].map(async table=>{for(const row of await rows(table,'AppId IN ('+parentIds.slice(i,i+100).map(quote).join(',')+') AND IsDeleted=false'))await add(row,table);}));
  const companies=[...new Set([...registry.values()].map(value=>value.record.company_id).filter(id=>id&&!registry.has(id)))];
  for(let i=0;i<companies.length;i+=100)for(const row of await rows('Companies','AppId IN ('+companies.slice(i,i+100).map(quote).join(',')+') AND IsDeleted=false'))await add(row,'Companies');
  state.records=[...registry.values()].map(value=>value.record);return {state,registry};
}
export async function nativeWorkingState(body,identityOnly=false){const state=await metadata();if(!state.users.length)return null;if(identityOnly){if(body.operation==='bootstrap')for(const row of await rows('Settings',"SettingKey LIKE 'lead-view:*' AND IsDeleted=false"))if(row.SettingKey)state.settings.push({key:row.SettingKey,value:row.SettingValue||''});return {state,registry:new Map()};}const registry=new Map(),selected=new Set([body.id,body.companyId,...Object.values(body.data||{}).filter(v=>typeof v==='string'&&/^[0-9a-f-]{36}$/i.test(v))].filter(Boolean)),leadMutation=body.kind==='record'&&body.module==='enquiries'&&['create','edit'].includes(body.operation),targetedAction=['transition','stage-override','followup'].includes(body.kind),phoneTail=leadMutation&&body.operation==='create'?leadPhoneTail(body):'';
  if(body.kind==='lead-view'){for(const row of await rows('Settings',"SettingKey LIKE 'lead-view:*' AND IsDeleted=false"))if(row.SettingKey)state.settings.push({key:row.SettingKey,value:row.SettingValue||''});return {state,registry};}
  if(body.operation==='history'){
    const add=async(row,table)=>{const frame=await payload(row),record=frame?.record||frame;if(!record?.id||typeof record.data!=='string')throw fail('Invalid stored record.',503);registry.set(record.id,{row,record,frame,table});includeFrameAudits(state,frame);};
    await Promise.all(Object.entries(nativeTables).map(async([,table])=>{for(const row of await rows(table,'AppId='+quote(body.id)+' AND IsDeleted=false'))await add(row,table);}));
    const parent=registry.get(body.id)?.record;
    const leadId=parent?.module==='opportunities'?JSON.parse(parent.data).enquiryId:'';
    if(leadId)for(const row of await rows('Leads','AppId='+quote(leadId)+' AND IsDeleted=false'))await add(row,'Leads');
    await Promise.all([...registry.keys()].map(async id=>{
      const [notes,audits]=await Promise.all([
        rows('Settings','SettingKey LIKE '+quote('zoho-note:'+id+':*')+' AND IsDeleted=false'),
        rows('AuditLog','Target IN ('+quote('record:'+id)+','+quote('lead:'+id)+') AND IsDeleted=false')
      ]);
      const decoded=await Promise.all(notes.map(payload));for(const value of decoded)if(value?.key&&value.value)state.settings.push(value);
      for(const value of await Promise.all(audits.map(payload)))if(value?.id&&!state.audit.some(a=>a.id===value.id))state.audit.push(value);
    }));
    state.records=[...registry.values()].map(value=>value.record);
    return {state,registry};
  }
  const jobs=Object.entries(nativeTables).map(async([module,table])=>{if(['enquiries','leadEnquiries'].includes(module)&&!selected.size&&!phoneTail)return;let where;if(body.operation==='read'&&body.id)where=recordReadWhere(module,body.id,quote,body.module);else if(leadMutation){const conditions=selected.size?['AppId IN ('+[...selected].map(quote).join(',')+')']:[];if(module==='enquiries'&&phoneTail)conditions.push('Phone LIKE '+quote('*'+phoneTail));where=(conditions.length?'('+conditions.join(' OR ')+')':'0=1')+' AND IsDeleted=false';}else if(targetedAction){const conditions=selected.size?['AppId IN ('+[...selected].map(quote).join(',')+')']:[];if(module==='activities'&&body.id)conditions.push('LeadAppId='+quote(body.id),'OpportunityAppId='+quote(body.id));if(module==='proposals'&&body.id)conditions.push('OpportunityAppId='+quote(body.id));where=(conditions.length?'('+conditions.join(' OR ')+')':'0=1')+' AND IsDeleted=false';}else where=['enquiries','leadEnquiries'].includes(module)?(selected.size?'AppId IN ('+[...selected].map(quote).join(',')+')':'0=1'):'IsDeleted=false';for(const row of await rows(table,where)){const frame=await payload(row);if(!frame){if(selected.has(row.AppId))throw fail('Full record requires the transaction path.',428);continue;}const record=frame.record||frame;if(row.IsDeleted===true||row.IsDeleted===1||row.IsDeleted==='true')continue;if(!record.id||typeof record.data!=='string')throw fail('Invalid stored record.',503);if(selected.has(record.id)&&String(row.EntityUpdatedAt||'').startsWith('lock:'))throw fail('This record requires the transaction path.',428);const prior=registry.get(record.id);if(!prior||prior.record.updated_at<=record.updated_at)registry.set(record.id,{row,record,frame,table});state.records.push(record);includeFrameAudits(state,frame);}});await Promise.all(jobs);
  if(body.operation==='read'&&body.id){
    const parent=registry.get(body.id)?.record;if(parent){const d=JSON.parse(parent.data),ids=[parent.company_id,d.enquiryId,d.contactId,d.opportunityId,d.proposalId,d.acceptedProposalId,d.convertedOpportunityId].filter(id=>id&&!registry.has(id));
      if(ids.length)await Promise.all(Object.entries(nativeTables).map(async([module,table])=>{for(const row of await rows(table,'AppId IN ('+ids.map(quote).join(',')+') AND IsDeleted=false')){const frame=await payload(row),record=frame?.record||frame;if(record?.id&&typeof record.data==='string'){const prior=registry.get(record.id);if(!prior||prior.record.updated_at<=record.updated_at)registry.set(record.id,{row,record,frame,table});if(frame.audit)state.audit.push(frame.audit);}}}));
      if(parent.module==='enquiries')for(const row of await rows('Enquiries','LeadAppId='+quote(parent.id)+' AND IsDeleted=false')){const frame=await payload(row),record=frame?.record||frame;if(record?.id&&typeof record.data==='string'){registry.set(record.id,{row,record,frame,table:'Enquiries'});if(frame.audit)state.audit.push(frame.audit);}}
    }
  }
  const historyIds=[body.id];const selectedRecord=registry.get(body.id)?.record;if(selectedRecord?.module==='opportunities'){const lead=JSON.parse(selectedRecord.data).enquiryId;if(lead)historyIds.push(lead);}
  if(body.id)await Promise.all(historyIds.map(async id=>{await Promise.all([
    (async()=>{for(const row of await rows('Settings',"SettingKey LIKE "+quote('zoho-note:'+id+':*')+' AND IsDeleted=false')){const value=await payload(row);if(value?.key&&value.value)state.settings.push(value);}})(),
    (async()=>{for(const audit of await rows('AuditLog','Target IN ('+quote('record:'+id)+','+quote('lead:'+id)+') AND IsDeleted=false')){const value=await payload(audit);if(value&&!state.audit.some(a=>a.id===value.id))state.audit.push(value);}})()
  ]);}));
  state.records=[...registry.values()].map(value=>value.record);state.audit=[...new Map(state.audit.map(audit=>[audit.id,audit])).values()];
  return {state,registry};
}
export async function reserveRecords(records){const leases=[];try{for(const record of [...new Map(records.map(r=>[r.id,r])).values()].sort((a,b)=>a.id.localeCompare(b.id))){const table=nativeTables[record.module],lock='lock:'+Date.now()+':'+Math.random().toString(16).slice(2,10);const result=await query('UPDATE '+table+' SET EntityUpdatedAt='+quote(lock)+' WHERE AppId='+quote(record.id)+' AND EntityUpdatedAt='+quote(record.updated_at)+' AND IsDeleted=false');if(!result.length)throw fail('This record is being updated or changed. Refresh and retry.');leases.push({table,id:record.id,old:record.updated_at,lock});}return leases;}catch(e){await releaseRecords(leases);throw e;}}
export async function releaseRecords(leases){for(const lease of leases||[])await query('UPDATE '+lease.table+' SET EntityUpdatedAt='+quote(lease.old)+' WHERE AppId='+quote(lease.id)+' AND EntityUpdatedAt='+quote(lease.lock));}
function dependencies(records){return new Set(records.flatMap(r=>{const d=JSON.parse(r.data);return [r.company_id,...Object.values(d).filter(v=>typeof v==='string'&&/^[0-9a-f-]{36}$/i.test(v))].filter(Boolean);}));}
export async function reserveDatabaseChanges(db,before,after){const oldById=new Map(before.records.map(r=>[r.id,r])),created=new Set(after.records.filter(r=>!oldById.has(r.id)).map(r=>r.id)),ids=new Set([...oldById.keys(),...dependencies(after.records)]),records=[];for(const id of ids){if(created.has(id))continue;const record=oldById.get(id)||db.prepare('SELECT * FROM records WHERE id=?').get(id);if(record)records.push({...record});}return reserveRecords(records);}
async function writeDirectSettings(after,before){const keys=[...new Set([...after.settings,...before.settings].map(setting=>setting.key))],existing=keys.length?await rows('Settings','SettingKey IN ('+keys.map(quote).join(',')+')'):[],byKey=new Map(existing.map(row=>[row.SettingKey,row])),creates=[],updates=[],retained=new Set(after.settings.map(setting=>setting.key));for(const setting of after.settings){const row={AppId:setting.key,SettingKey:setting.key,SettingValue:setting.value,IsDeleted:false},prior=byKey.get(setting.key);if(prior)updates.push({...row,ROWID:prior.ROWID});else creates.push(row);}for(const setting of before.settings){if(retained.has(setting.key))continue;const prior=byKey.get(setting.key);if(prior)updates.push({ROWID:prior.ROWID,IsDeleted:true});}if(creates.length)await insert('Settings',creates);if(updates.length)await update('Settings',updates);}
export async function writeDirect(after,before,registry,db){const changed=entities.filter(entity=>after[entity].length||before[entity].length);if(changed.every(entity=>entity==='settings')){await writeDirectSettings(after,before);return;}if(!after.records.length||after.records.length>25||before.records.length>25||!after.audit.length||after.audit.length>50||changed.some(entity=>!['records','audit'].includes(entity)))throw fail('Use the transaction path for this change.',400);const oldById=new Map(before.records.map(record=>[record.id,record])),prepared=new Map(),leases=await reserveDatabaseChanges(db,before,after);
  try{for(const record of after.records){const table=nativeTables[record.module],state=empty(),prior=registry.get(record.id),audits=after.audit.filter(audit=>audit.target==='record:'+record.id||audit.target==='lead:'+record.id);if(oldById.has(record.id)&&!prior)throw fail('Record unavailable.',404);for(const audit of prior?.frame?.audits||[prior?.frame?.audit])if(audit)await repairAudit(audit);state.records=[record];const row=project(state)[table][0];row.DataJson=await stored({_nativeRecord:true,record,audit:audits.at(-1),audits,references:[...dependencies([record])]});const group=prepared.get(table)||{creates:[],updates:[]};if(oldById.has(record.id))group.updates.push({...row,ROWID:prior.row.ROWID});else group.creates.push(row);prepared.set(table,group);}for(const[table,group]of prepared){if(group.creates.length)await insert(table,group.creates);if(group.updates.length)await update(table,group.updates);}for(const audit of after.audit)try{await writeAudit(audit);}catch(e){console.error('Native audit projection pending:',e.message);}for(const record of after.records){const old=oldById.get(record.id),state=empty();state.records=[record];const derived=project(state).FollowUps;try{const existing=await rows('FollowUps','AppId='+quote(record.id));if(derived.length){if(existing.length)await update('FollowUps',[{...derived[0],ROWID:existing[0].ROWID}]);else await insert('FollowUps',derived);}else if(old&&project({...empty(),records:[old]}).FollowUps.length&&existing.length)await update('FollowUps',[{ROWID:existing[0].ROWID,IsDeleted:true,Status:'Cancelled'}]);}catch(e){console.error('Native follow-up projection pending:',e.message);}}
  }finally{await releaseRecords(leases);}
}
export async function mergeNativeRecords(db,committedAt,repair=false){
 db.exec('PRAGMA foreign_keys=OFF');
 try{
 const pendingAudits=[];
const jobs=Object.entries(nativeTables).map(async([module,table])=>{for(const row of await rows(table,"DataJson LIKE '*_nativeRecord*' AND IsDeleted=false")){const frame=await payload(row);if(!frame?._nativeRecord||!frame.record)continue;const r=frame.record,existing=db.prepare('SELECT updated_at FROM records WHERE id=?').get(r.id);if(!existing||existing.updated_at<r.updated_at){const keys=Object.keys(r);db.prepare('INSERT INTO records ('+keys.join(',')+') VALUES ('+keys.map(()=>'?').join(',')+') ON CONFLICT(id) DO UPDATE SET '+keys.filter(k=>k!=='id').map(k=>k+'=excluded.'+k).join(',')).run(...Object.values(r));}for(const a of frame.audits||[frame.audit])if(a){if(repair)pendingAudits.push(a);db.prepare('INSERT OR IGNORE INTO audit (id,actor_id,action,target,details,created_at) VALUES (?,?,?,?,?,?)').run(a.id,a.actor_id,a.action,a.target,a.details,a.created_at);}}});await Promise.all(jobs);
  for(const row of await rows('AuditLog','EventTime>'+quote(committedAt)+' AND IsDeleted=false')){confirmedAudits.add(row.AppId);if(db.prepare('SELECT 1 FROM audit WHERE id=?').get(row.AppId))continue;const a=await payload(row);if(a?.id)db.prepare('INSERT OR IGNORE INTO audit (id,actor_id,action,target,details,created_at) VALUES (?,?,?,?,?,?)').run(a.id,a.actor_id,a.action,a.target,a.details,a.created_at);}
  if(repair)await repairAuditBatch(pendingAudits,{confirmed:confirmedAudits,readExisting:async ids=>(await query('SELECT AppId FROM AuditLog WHERE AppId IN ('+ids.map(quote).join(',')+') AND IsDeleted=false LIMIT 0,200')).map(row=>(row.AuditLog||row).AppId),write:writeAudit});
 }finally{db.exec('PRAGMA foreign_keys=ON');}
}

export async function checkNativeDeletions(before,after){const retained=new Set(after.records.map(r=>r.id)),deleted=before.records.filter(r=>!retained.has(r.id)),deletedIds=new Set(deleted.map(r=>r.id));for(const old of deleted){for(const table of Object.values(nativeTables)){for(const row of await rows(table,'DataJson LIKE '+quote('*'+old.id+'*')+' AND IsDeleted=false')){const frame=await payload(row),record=frame?.record||frame;if(record?.id&&!deletedIds.has(record.id)&&dependencies([record]).has(old.id))throw fail('This record has linked records. Remove or relink them before deleting.',400);}}}}

export async function markConfiguration(revision){const old=await rows('Settings',"SettingKey='native_configuration_revision'"),row={AppId:'native_configuration_revision',SettingKey:'native_configuration_revision',SettingValue:String(revision),IsDeleted:false};if(old.length)await update('Settings',[{...row,ROWID:old[0].ROWID}]);else await insert('Settings',[row]);}
export async function syncAuthenticationSettings(db){
  const desired=db.prepare("SELECT key,value FROM settings WHERE key LIKE 'password:%' OR key LIKE 'session:%'").all();
  const remote=await rows('Settings',"SettingKey LIKE 'password:*' OR SettingKey LIKE 'session:*'");
  const byKey=new Map(remote.map(row=>[row.SettingKey,row])),wanted=new Set(desired.map(row=>row.key));
  const creates=[],updates=[];
  for(const setting of desired){
    const row={AppId:setting.key,SettingKey:setting.key,SettingValue:setting.value,IsDeleted:false},existing=byKey.get(setting.key);
    if(!existing)creates.push(row);
    else if(existing.SettingValue!==setting.value||existing.IsDeleted===true||existing.IsDeleted===1||existing.IsDeleted==='true')updates.push({...row,ROWID:existing.ROWID});
  }
  for(const existing of remote)if(!wanted.has(existing.SettingKey)&&!(existing.IsDeleted===true||existing.IsDeleted===1||existing.IsDeleted==='true'))updates.push({ROWID:existing.ROWID,IsDeleted:true});
  for(let i=0;i<creates.length;i+=100)await insert('Settings',creates.slice(i,i+100));
  for(let i=0;i<updates.length;i+=100)await update('Settings',updates.slice(i,i+100));
}
export async function repairCommittedRecords(after,leases){for(const record of after.records){const table=nativeTables[record.module],existing=await rows(table,'AppId='+quote(record.id)),owned=leases.some(l=>l.id===record.id&&l.lock===existing[0]?.EntityUpdatedAt);if(existing.length&&!owned)continue;const state=empty();state.records=[record];const row=project(state)[table][0];row.DataJson=await stored({_nativeRecord:true,record,references:[...dependencies([record])]});if(existing.length)await update(table,[{...row,ROWID:existing[0].ROWID}]);else await insert(table,[row]);}}

export async function recoverNativeLeases(db){for(const [module,table] of Object.entries(nativeTables)){for(const row of await rows(table,"EntityUpdatedAt LIKE 'lock:*' AND IsDeleted=false")){const started=Number(String(row.EntityUpdatedAt).split(':')[1]);if(!started||Date.now()-started<60000)continue;const record=db.prepare('SELECT * FROM records WHERE id=?').get(row.AppId);if(!record){await update(table,[{ROWID:row.ROWID,IsDeleted:true,EntityUpdatedAt:new Date().toISOString()}]);continue;}const state=empty();state.records=[{...record}];const replacement=project(state)[table][0];replacement.DataJson=await stored({_nativeRecord:true,record:{...record},references:[...dependencies([{...record}])]});await update(table,[{...replacement,ROWID:row.ROWID}]);}}}
