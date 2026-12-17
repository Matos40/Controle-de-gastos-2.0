export const monitorEnabled=true;
export const monitorEndpoint='https://raytech-monitor-production-gateway-w53q6gh2xq-uc.a.run.app/api/workspaceInvoiceMonitorAdmin';
const officialOrigin='https://matos40.github.io';
const validUid=value=>typeof value==='string'&&/^[-\w]{1,128}$/.test(value);
const countKeys=['requests','reads','completed','failed','pending'];
const validCount=value=>Number.isSafeInteger(value)&&value>=0;
function validMetric(value){
  if(!value||!countKeys.every(key=>validCount(value[key]))||value.reads>value.requests||
    value.reads!==value.completed+value.failed+value.pending||!['known','partial','unknown'].includes(value.tokenState)||
    (value.tokensReported!==null&&!validCount(value.tokensReported)))return false;
  const f=value.formats;
  return f===undefined||(validCount(f.pdf)&&validCount(f.image)&&validCount(f.unknown)&&f.pdf+f.image+f.unknown===value.reads);
}
export function createMonitorPage({enabled=monitorEnabled,origin,getSession,uid,transport=fetch}){
  return async(period,uids)=>{
    if(enabled!==true)return {disabled:true};
    if(origin!==officialOrigin)return {denied:true};
    if(!/^20\d\d-(0[1-9]|1[0-2])$/.test(period)||period>new Date().toISOString().slice(0,7)||
      !Array.isArray(uids)||uids.length<1||uids.length>20||uids.some(value=>!validUid(value))||new Set(uids).size!==uids.length)
      return {unavailable:true};
    const session=getSession();
    if(!session||session.uid!==uid)return {denied:true};
    try{
      const token=await session.getIdToken();
      if(typeof token!=='string'||!token||getSession()!==session)return {denied:true};
      const response=await transport(monitorEndpoint,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
        signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
        body:JSON.stringify({period,uids})});
      if(getSession()!==session)return {denied:true};
      if(response.status===401||response.status===403)return {denied:true,status:response.status};
      if(response.status===410)return {suspended:true,status:410};
      if(!response.ok)return {unavailable:true,status:response.status};
      const page=await response.json();
      if(getSession()!==session)return {denied:true};
      const rows=page?.observed?.rows;
      if(page?.scope!=='admin'||page.period!==period||!['absent','unknown'].includes(page.state)||!Array.isArray(rows)||
        rows.length!==uids.length||rows.some(row=>!uids.includes(row?.uid)||!['absent','unknown'].includes(row.state))||
        new Set(rows.map(row=>row.uid)).size!==uids.length||
        rows.some(row=>row.state==='unknown'&&!validMetric(row))||
        (page.observed.total!==undefined&&!validMetric(page.observed.total)))return {unavailable:true};
      return page;
    }catch{return getSession()===session?{connectionError:true}:{denied:true};}
  };
}
