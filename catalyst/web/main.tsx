import React from 'react';
import {createRoot} from 'react-dom/client';
import CRM from '../../app/crm';
import '../../app/globals.css';
import '../../app/oho-projects-theme.css';
import SailingWallpaper from '../../components/sailing-wallpaper';
import {installIncidentReporting} from '../../lib/incident-client';
const nativeFetch=window.fetch.bind(window);
const monitoredFetch=installIncidentReporting(nativeFetch);
window.fetch=((input:RequestInfo|URL,options?:RequestInit)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
  if(url.origin===location.origin&&['/api/crm','/api/identity','/api/documents'].includes(url.pathname)){
    const mapped='/server/ohocrm'+url.pathname+url.search;
    return monitoredFetch(input instanceof Request?new Request(new URL(mapped,location.href),input):mapped,{...options,credentials:'same-origin'});
  }
  return monitoredFetch(input,options);
}) as typeof window.fetch;
createRoot(document.getElementById('root')!).render(<><SailingWallpaper/><CRM/></>);
