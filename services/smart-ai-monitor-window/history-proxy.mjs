const gatewayService='raytech-monitor-production-gateway-';
const gatewayPath='/api/workspaceInvoiceMonitorAdmin';
const officialOrigin='https://matos40.github.io';
const metricFields=['requests','reads','completed','failed','pending'];
const count=value=>Number.isSafeInteger(value)&&value>=0;

export function validateGatewayOrigin(value){
  const url=new URL(value);
  if(url.protocol!=='https:'||url.origin!==value||url.pathname!=='/'||url.search||url.hash||
    !url.hostname.startsWith(gatewayService)||!url.hostname.endsWith('.a.run.app'))
    throw Error('INVALID_MONITOR_GATEWAY_ORIGIN');
  return value;
}

export function createOwnerHistoryProxy({gatewayOrigin,readWindow,fetchImpl=fetch,now=Date.now}){
  const destination=validateGatewayOrigin(gatewayOrigin);
  let inFlight=false;
  return async function query({session,token,period}){
    if(!session?.uid||typeof token!=='string'||!token||!/^20\d\d-(0[1-9]|1[0-2])$/.test(period)||
      period>new Date(now()).toISOString().slice(0,7))return {status:400,body:{state:'invalid_request'}};
    if(inFlight)return {status:429,body:{state:'query_busy'}};
    inFlight=true;
    try{
      const reservation=await readWindow();
      if(reservation?.state!=='open'||reservation.resource!==
        'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-gateway'||
        !Number.isSafeInteger(reservation.deadline)||reservation.deadline<=now())
        return {status:410,body:{state:'window_closed'}};
      let response;
      try{
        response=await fetchImpl(destination+gatewayPath,{
          method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(7000),
          headers:{authorization:'Bearer '+token,origin:officialOrigin,'content-type':'application/json'},
          body:JSON.stringify({period,scope:'self'})
        });
      }catch{
        // The gateway may have admitted the POST before the connection failed.
        // Never retry; the caller must treat persistence as unknown.
        return {status:504,body:{state:'unknown'}};
      }
      if(response.status!==200){
        const state=response.status===401?'unauthorized':response.status===403?'denied':
          response.status===410?'suspended_or_closed':response.status===429?'quota_or_busy':
            response.status>=500?'unknown':'unavailable';
        return {status:response.status,body:{state}};
      }
      let result;
      try{result=await response.json();}catch{return {status:502,body:{state:'unknown'}};}
      const rows=result?.scope==='self'&&result.period===period&&Array.isArray(result?.observed?.rows)
        ?result.observed.rows:null;
      if(!rows||rows.length!==1||rows[0]?.uid!==session.uid)return {status:502,body:{state:'unknown'}};
      const row=rows[0];
      if(row.state==='absent')return {status:200,body:{state:'absent',period}};
      if(row.state!=='unknown')return {status:502,body:{state:'unknown'}};
      const metrics={};
      for(const key of metricFields){if(count(row[key]))metrics[key]=row[key];}
      if(count(row.tokensReported))metrics.tokensReported=row.tokensReported;
      if(['known','partial','unknown'].includes(row.tokenState))metrics.tokenState=row.tokenState;
      if(row.formats&&['pdf','image','unknown'].every(key=>count(row.formats[key])))
        metrics.formats={pdf:row.formats.pdf,image:row.formats.image,unknown:row.formats.unknown};
      const complete=metricFields.every(key=>count(row[key]))&&
        ['known','partial','unknown'].includes(row.tokenState);
      return {status:200,body:{state:complete?'present':'incomplete',period,...(Object.keys(metrics).length?{observed:metrics}:{})}};
    }finally{inFlight=false;}
  };
}

