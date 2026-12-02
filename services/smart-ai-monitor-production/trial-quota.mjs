const MAX_POSTS = 10;
const MAX_WINDOW_MS = 20 * 60 * 1000;
export const trialService = 'raytech-monitor-production-admin-trial';
export const quotaBucket = 'raytech-3d-monitor-prod-trial-quota';
const account = 'raytech-monitor-prod-read@raytech-3d.iam.gserviceaccount.com';
const metadata = 'http://metadata.google.internal/computeMetadata/v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const generation = /^[1-9]\d{0,29}$/;
const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;

export function trialWindow(id, startsAt, expiresAt) {
  const start=Date.parse(startsAt), end=Date.parse(expiresAt);
  if(!uuid.test(id??'')||!utc.test(startsAt??'')||!utc.test(expiresAt??'')||
    !Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>MAX_WINDOW_MS)
    throw Error('INVALID_TRIAL_WINDOW');
  return Object.freeze({id,startsAt,expiresAt,start,end});
}

export function createTrialQuota({window,store,clock=Date.now}) {
  const open=()=>clock()>=window.start&&clock()<window.end;
  return async ()=>{
    if(!open())return 'closed';
    const signal=AbortSignal.timeout(2500);
    try {
      for(let attempt=0;attempt<4;attempt++){
        const {value,version}=await store.read(signal);
        if(value?.id!==window.id||value.startsAt!==window.startsAt||value.expiresAt!==window.expiresAt||
          !Number.isInteger(value.used)||value.used<0||value.used>MAX_POSTS||
          typeof version!=='string'||!generation.test(version))return 'unavailable';
        if(!open())return 'closed';
        if(value.used===MAX_POSTS)return 'exhausted';
        const committed=await store.replace({...value,used:value.used+1},version,signal);
        if(committed===true)return open()?'admitted':'closed';
        if(committed!==false)return 'unavailable';
      }
      return 'unavailable';
    }catch{return 'unavailable';}
  };
}

export async function verifyTrialRuntime(service,transport=fetch){
  if(service!==trialService)throw Error('INVALID_TRIAL_SERVICE');
  return verifyProductionMonitorIdentity(transport);
}

export async function verifyProductionMonitorIdentity(transport=fetch){
  const read=async path=>{
    const response=await transport(metadata+'/'+path,{headers:{'Metadata-Flavor':'Google'},redirect:'error',signal:AbortSignal.timeout(1500)});
    if(!response.ok)throw Error('METADATA_UNAVAILABLE');
    return (await response.text()).trim();
  };
  const [project,identity]=await Promise.all([read('project/project-id'),read('instance/service-accounts/default/email')]);
  if(project!=='raytech-3d'||identity!==account)throw Error('INVALID_TRIAL_IDENTITY');
}

export function createStorageQuotaStore(window,transport=fetch) {
  return createGenerationStore(quotaBucket,'trials/'+window.id+'.json',transport);
}

export function createGenerationStore(bucket,object,transport=fetch) {
  const bucketPath='/b/'+bucket+'/o';
  const resource='https://storage.googleapis.com/storage/v1'+bucketPath+'/'+encodeURIComponent(object);
  const upload='https://storage.googleapis.com/upload/storage/v1'+bucketPath;
  const authenticated=async (url,signal,options={})=>{
    const credentials=await transport(metadata+'/instance/service-accounts/default/token',
      {headers:{'Metadata-Flavor':'Google'},redirect:'error',signal});
    if(!credentials.ok)throw Error('QUOTA_IDENTITY_UNAVAILABLE');
    const {access_token:token}=await credentials.json();
    if(typeof token!=='string'||!token)throw Error('QUOTA_IDENTITY_INVALID');
    return transport(url,{...options,headers:{...options.headers,authorization:'Bearer '+token},redirect:'error',signal});
  };
  return {
    async read(signal){
      const meta=await authenticated(resource+'?fields=generation',signal);
      if(!meta.ok)throw Error('QUOTA_METADATA_UNAVAILABLE');
      const {generation:version}=await meta.json();
      if(typeof version!=='string'||!generation.test(version))throw Error('QUOTA_GENERATION_INVALID');
      const body=await authenticated(resource+'?'+new URLSearchParams({alt:'media',generation:version}),signal);
      if(body.status===404||body.status===412)throw Error('QUOTA_SNAPSHOT_CHANGED');
      if(!body.ok)throw Error('QUOTA_READ_UNAVAILABLE');
      return {value:await body.json(),version};
    },
    async replace(value,version,signal){
      if(typeof version!=='string'||!generation.test(version))throw Error('QUOTA_GENERATION_INVALID');
      const query=new URLSearchParams({uploadType:'media',name:object,ifGenerationMatch:version});
      const response=await authenticated(upload+'?'+query,signal,
        {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
      if(response.status===412)return false;
      if(!response.ok)throw Error('QUOTA_WRITE_UNCONFIRMED');
      return true;
    },
  };
}
