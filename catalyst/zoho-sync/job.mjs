import catalyst from 'zcatalyst-sdk-node';
import {requestContext} from '../cloud/context.mjs';
import {runLeadSync} from './runner.mjs';
import {incidentContext,incidentReport,sendIncident} from '../cloud/incidents.mjs';
export default async function handler(jobRequest,context){
 const c={...incidentContext(),functionName:'zoholeadsync'};
 try{
  c.app=catalyst.initialize(context,{scope:'admin'});
  c.requestBody=jobRequest?.getAllJobParams?.();
  await requestContext.run(c,async()=>{await runLeadSync();});context.closeWithSuccess();
 }catch(error){await sendIncident(c.app,incidentReport(c,500,error));context.closeWithFailure();}
}
