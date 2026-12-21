// Push down only predicates that have equivalent indexed Catalyst columns.
// Unsupported criteria retain the canonical query path instead of silently
// changing search/filter semantics.
export function nativePagePlan(module,params,ownerWhere,quote){
  if(!params||params.get('mode')!=='page'||params.get('search')?.trim()||params.get('globalSearch')==='1')return null;
  if(!['enquiries','opportunities','companies','contacts','invoices','projects','proposals','activities','leadEnquiries','integrationErrors'].includes(module))return null;
  const page=Number(params.get('page')||0),size=Number(params.get('pageSize')||10);
  if(!Number.isInteger(page)||page<0||!Number.isInteger(size)||size<1||size>100)return null;
  const conditions=[ownerWhere==='1=1'?'IsDeleted=false':`(${ownerWhere}) AND IsDeleted=false`];
  const column=['enquiries','opportunities'].includes(module)?'Stage':module==='companies'?'Relationship':module==='contacts'?null:'Status';
  const stages=module==='enquiries'?{New:'New Lead',Reviewing:'Not Contacted',Contacted:'Not Contacted','Not connected':'Not Contacted',Qualified:'Discovery completed','Not qualified':'Disqualified'}:module==='opportunities'?{'New enquiry':'Solution planning',Qualification:'Solution planning',Discovery:'Solution planning',Proposal:'Proposal sent'}:{};
  const stageCondition=value=>{
    const aliases=[value,...Object.keys(stages).filter(key=>stages[key]===value)];
    const emptyDefault=module==='enquiries'&&value==='New Lead'||module==='opportunities'&&value==='Solution planning';
    return `(${column} IN (${aliases.map(quote).join(',')})${emptyDefault?` OR ${column} IS NULL`:''})`;
  };
  const filter=params.get('filter')||'All';
  if(filter==='Mine'&&params.get('owner')&&!['mine','all'].includes(params.get('owner')))return null;
  if(!['All','Mine'].includes(filter)){
    if(!column)return null;
    if(['Overdue','Due today','Upcoming','No follow-up','Follow-up completed','Completed','Cancelled'].includes(filter))return null;
    conditions.push(stageCondition(filter));
  }
  if(module==='enquiries'&&params.get('criteria')){
    let criteria;try{criteria=JSON.parse(params.get('criteria'));}catch{return null;}
    if(!criteria||Array.isArray(criteria)||typeof criteria!=='object'||Object.values(criteria).some(value=>typeof value!=='string'))return null;
    if(['followup','company','zohoCRMId','fromDate','toDate','fromTime','toTime'].some(key=>criteria[key]))return null;
    const converted="(Stage='Converted' OR (ConvertedOpportunityAppId IS NOT NULL AND ConvertedOpportunityAppId!=''))";
    const notConverted="((Stage IS NULL OR Stage!='Converted') AND (ConvertedOpportunityAppId IS NULL OR ConvertedOpportunityAppId=''))";
    const lost="Stage IN ('Lead Lost','Disqualified','Junk Lead','Not qualified')";
    if(criteria.view==='Active Leads')conditions.push(notConverted,"(Stage IS NULL OR Stage NOT IN ('Lead Lost','Disqualified','Junk Lead','Not qualified'))");
    else if(criteria.view==='Archived / Converted')conditions.push(converted);
    else if(criteria.view==='Lost / Disqualified')conditions.push(lost);
    if(criteria.stage)conditions.push(stageCondition(criteria.stage));
    if(criteria.source)conditions.push('Source='+quote(criteria.source));
    if(criteria.owner)conditions.push(criteria.owner==='unassigned'?"(OwnerAppId IS NULL OR OwnerAppId='')":'OwnerAppId='+quote(criteria.owner));
  }
  if(params.get('companyId'))conditions.push('CompanyAppId='+quote(params.get('companyId')));
  if(params.get('accepted')==='1'){if(!column)return null;conditions.push(stageCondition('Accepted'));}
  return {page,size,column,where:conditions.join(' AND '),normalize:stage=>stages[stage]||stage||(module==='enquiries'?'New Lead':module==='opportunities'?'Solution planning':'')};
}
