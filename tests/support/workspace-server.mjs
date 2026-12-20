import {normalizeData,hasPermission,visibleOwner} from '../../lib/model.ts';
let db,batchHook;export function install(value){db=value;}
export function beforeBatch(callback){batchHook=callback;}
export class APIError extends Error{constructor(message,status=400){super(message);this.status=status;}}
export async function rows(sql,...args){return db.prepare(sql).all(...args);}
export async function allRecords(where='',args=[],suffix=''){return db.prepare('SELECT id,module,title,owner_id AS ownerId,company_id AS companyId,data,created_at AS createdAt,updated_at AS updatedAt FROM records'+(where?' WHERE '+where:'')+' ORDER BY updated_at DESC '+suffix).all(...args).map(r=>({...r,data:normalizeData(r.module,JSON.parse(r.data))}));}
export function canSee(c,r){return hasPermission(c.permissions,r.module,'view')&&visibleOwner(c.me,c.members.find(u=>u.id===r.ownerId),c.roles);}
export function permit(c,module,action){if(!hasPermission(c.permissions,module,action))throw new APIError('Permission denied',403);}
export function database(){
  const statement=(sql,args=[])=>({sql,args,bind:(...values)=>statement(sql,values),all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}})});
  return {prepare:sql=>statement(sql),batch:async statements=>{if(batchHook){const hook=batchHook;batchHook=undefined;hook(statements);}db.exec('BEGIN');try{const result=[];for(const item of statements)result.push(await item.run());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}};
}
