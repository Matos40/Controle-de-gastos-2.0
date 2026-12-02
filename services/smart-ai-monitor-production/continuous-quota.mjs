import {createGenerationStore,verifyProductionMonitorIdentity} from './trial-quota.mjs';

export const continuousService='raytech-monitor-production-admin';
export const continuousBucket='raytech-3d-monitor-prod-read-quota';
export const continuousObject='control/current.json';

export async function verifyContinuousRuntime(service,transport=fetch) {
  if(service!==continuousService)throw Error('INVALID_CONTINUOUS_SERVICE');
  await verifyProductionMonitorIdentity(transport);
}

export function createContinuousAdmission({maxPosts,store=createGenerationStore(continuousBucket,continuousObject),clock=Date.now}) {
  if(!Number.isSafeInteger(maxPosts)||maxPosts<=0)throw Error('INVALID_MONTHLY_POST_LIMIT');
  const month=()=>new Date(clock()).toISOString().slice(0,7);
  return async ()=>{
    const signal=AbortSignal.timeout(2500);
    try {
      const period=month();
      for(let attempt=0;attempt<4;attempt++){
        const {value,version}=await store.read(signal);
        if(!value||typeof value.enabled!=='boolean'||value.period!==period||
          !Number.isSafeInteger(value.used)||value.used<0||
          typeof version!=='string'||!(/^[1-9]\d{0,29}$/).test(version))
          return 'unavailable';
        if(!value.enabled)return 'closed';
        if(value.used>=maxPosts)return 'exhausted';
        if(month()!==period)return 'closed';
        const saved=await store.replace({...value,used:value.used+1},version,signal);
        if(saved===true)return month()===period?'admitted':'closed';
        if(saved!==false)return 'unavailable';
      }
      return 'unavailable';
    }catch{return 'unavailable';}
  };
}
