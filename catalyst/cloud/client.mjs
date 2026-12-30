import {current} from './context.mjs';
import config from '../project.json';
import {concurrencyLimit} from '../concurrency.mjs';
const schedule=concurrencyLimit(6);
function execute(sql){const context=current();return schedule(async()=>{const start=performance.now();context.queryCount=(context.queryCount||0)+1;try{return await context.app.zcql().executeZCQLQuery(sql);}catch(error){context.lastFailedOperation={service:'ZCQL',queryShape:sql.replace(/'(?:''|[^'])*'/g,"'?'"),durationMs:Math.round(performance.now()-start)};throw error;}finally{context.queryMs=(context.queryMs||0)+performance.now()-start;}});}
export {config};
export const quote=value=>"'"+String(value).replaceAll('\\','\\\\').replaceAll("'","''")+"'";
export async function rows(table,where='',suffix=''){
  const result=[];let offset=0;
  for(;;){const page=await execute(`SELECT * FROM ${table}${where?' WHERE '+where:''}${suffix?' '+suffix:''} LIMIT ${offset},200`);const flat=page.map(r=>{const row=r[table]||r;if(table==='BackendCommits')for(const key of ['Revision','PreviousRevision','ChunkCount'])row[key]=Number(row[key]);return row;});result.push(...flat);if(flat.length<200)break;offset+=200;}
  return result;
}
export async function insert(table,items){return current().app.datastore().table(config.tables[table]).insertRows(items);}
export async function update(table,items){return current().app.datastore().table(config.tables[table]).updateRows(items);}

export async function first(table,where='',suffix=''){const page=await execute('SELECT * FROM '+table+(where?' WHERE '+where:'')+(suffix?' '+suffix:'')+' LIMIT 0,1');return page[0]?.[table]||page[0]||null;}

export async function query(sql){return execute(sql);}
