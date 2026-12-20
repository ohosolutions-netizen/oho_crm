import type {CRMRecord} from './model';
export function globalSearchResult(record:CRMRecord,accessible:boolean,ownerName:string,companyName:string):CRMRecord {
  if(accessible)return record;
  return {id:record.id,module:record.module,title:record.title,ownerId:record.ownerId,companyId:null,createdAt:'',updatedAt:'',data:{__restricted:'1',__ownerName:ownerName,companyName,status:record.data.status||'',stage:record.data.stage||''}};
}
const leadFields=new Set(['receivedDate','receivedTime','zohoCreatedTime','importedAt','status','source','contactName','email','phone','companyName','contactId','products','nextFollowUp','followUpTime','followUpAction','followUpStatus','followUpNeeded','discoveryDate','discoveryTime','convertedOpportunityId','notInterestedReason','zohoCRMId','zohoCRMStatus','zohoCRMOwner','discoveryActivityId']);
export function summarizeRecord(record:CRMRecord):CRMRecord{return record.module==='enquiries'?{...record,data:{...Object.fromEntries(Object.entries(record.data).filter(([key,value])=>leadFields.has(key)&&value)),__summary:'1'}}:record;}
