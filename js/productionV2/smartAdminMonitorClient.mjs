export const monitorEnabled=false;
// A production HTTPS endpoint is inserted only after its entry protection is verified.
export const monitorWindowEndpoint=null;
export const monitorEndpoint='https://raytech-monitor-production-gateway-w53q6gh2xq-uc.a.run.app/api/workspaceInvoiceMonitorAdmin';
const officialOrigin='https://matos40.github.io';

export function createMonitorPage({enabled=monitorEnabled,origin,getSession,uid,transport=fetch}) {
  return async (period,uids)=>{
    if(enabled!==true)return {disabled:true};
    if(origin!==officialOrigin)return {denied:true};
    if(!/^20\d\d-(0[1-9]|1[0-2])$/.test(period)||!Array.isArray(uids)||uids.length>20||
      uids.some(value=>typeof value!=='string'||!/^[-\w]{1,128}$/.test(value))||new Set(uids).size!==uids.length)
      return {unavailable:true};
    const session=getSession();
    if(!session||session.uid!==uid)return {denied:true};
    try {
      const token=await session.getIdToken();
      if(getSession()!==session)return {denied:true};
      const response=await transport(monitorEndpoint,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
        signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
        body:JSON.stringify({period,uids})});
      if(getSession()!==session||response.status===401||response.status===403)return {denied:true};
      if(response.status===410)return {suspended:true};
      if(!response.ok)return {unavailable:true};
      const page=await response.json();
      if(getSession()!==session)return {denied:true};
      if(page?.scope!=='admin'||page.period!==period||!['absent','unknown'].includes(page.state)||
        !Array.isArray(page.observed?.rows)||page.observed.rows.some(row=>!uids.includes(row?.uid)))
        return {unavailable:true};
      return page;
    } catch {
      return getSession()===session?{connectionError:true}:{denied:true};
    }
  };
}

export function createMonitorWindow({endpoint=monitorWindowEndpoint,origin,uid,getSession,reauthenticate,transport=fetch}) {
  if (!endpoint || origin!==officialOrigin) return undefined;
  const url=new URL(endpoint);
  if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search||url.pathname!=='/api/monitorWindow'){
    throw Error('MONITOR_WINDOW_ENDPOINT');
  }
  return async action=>{
    if(!['status','open','close'].includes(action))return {status:400};
    const session=getSession();
    if(!session||session.uid!==uid)return {status:401};
    try{
      if(action==='open')await reauthenticate(session);
      if(getSession()!==session)return {status:401};
      const token=await session.getIdToken(action==='open');
      if(getSession()!==session)return {status:401};
      const response=await transport(url.href,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
        signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
        body:JSON.stringify({action})});
      if(getSession()!==session)return {status:401};
      if(!response.ok)return {status:response.status};
      const result=await response.json();
      if(getSession()!==session)return {status:401};
      if(!['protected','arming','opening','open','closing','expired'].includes(result?.state)||
          (result.state==='open'&&!Number.isSafeInteger(result.deadline)))return {status:503};
      return {status:response.status,state:result.state,deadline:result.deadline};
    }catch{
      return getSession()===session?{status:503}:{status:401};
    }
  };
}
