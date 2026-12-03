export const monitorEnabled=false;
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
