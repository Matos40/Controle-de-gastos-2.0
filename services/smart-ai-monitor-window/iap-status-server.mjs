import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {initializeApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {GoogleAuth,OAuth2Client} from 'google-auth-library';
import {createIapStatusHandler} from './iap-status.mjs';
import {createOwnerHistoryProxy} from './history-proxy.mjs';
import {createRecurringClosureCheck,sweepJob} from './expiry-sweep.mjs';
import {createWindowController,gateway} from './controller.mjs';
import {createGatewayLifecycle} from './gateway-lifecycle.mjs';
import {createDelegationSelfTest} from './delegation-selftest.mjs';
import {createWindowStore} from './window-store.mjs';

const project='raytech-cg-producao';
const service='raytech-monitor-production-window-controller';
const audience='/projects/761761828111/locations/us-central1/services/'+service;
const env=process.env;
if(env.K_SERVICE!==service||['GOOGLE_APPLICATION_CREDENTIALS','FIREBASE_CONFIG','FIREBASE_AUTH_EMULATOR_HOST']
  .some(name=>env[name]!==undefined))throw Error('UNEXPECTED_RUNTIME');
const enabled=value=>value==='enabled';
for(const name of ['RAYTECH_WINDOW_OPEN_ENABLED','RAYTECH_WINDOW_PUBLIC_ACCESS','RAYTECH_WINDOW_REARM_ENABLED','RAYTECH_DELEGATION_TEST','RAYTECH_MONITOR_HISTORY_QUERY_ENABLED']){
  if(env[name]!==undefined&&!['enabled','disabled'].includes(env[name]))throw Error('INVALID_FEATURE_FLAG');
}
const openEnabled=enabled(env.RAYTECH_WINDOW_OPEN_ENABLED);
const publicWindowEnabled=enabled(env.RAYTECH_WINDOW_PUBLIC_ACCESS);
const rearmEnabled=enabled(env.RAYTECH_WINDOW_REARM_ENABLED);
const delegationTestEnabled=enabled(env.RAYTECH_DELEGATION_TEST);
const historyQueryEnabled=enabled(env.RAYTECH_MONITOR_HISTORY_QUERY_ENABLED);
if(openEnabled!==publicWindowEnabled||openEnabled&&delegationTestEnabled||rearmEnabled&&!openEnabled)throw Error('MUTUALLY_EXCLUSIVE_MODES');
const origin=env.RAYTECH_IAP_TRIAL_ORIGIN;
const ownerEmail=env.RAYTECH_IAP_OWNER_EMAIL;
let handle=async()=>new Response(null,{status:503});
if(origin){
  const url=new URL(origin);
  if(url.origin!==origin||url.protocol!=='https:'||!url.hostname.startsWith(service+'-')||!url.hostname.endsWith('.run.app')||
      !/^[^@\s]+@[^@\s]+$/.test(ownerEmail??''))throw Error('INVALID_TRIAL_CONFIGURATION');
  const firebase=JSON.parse(await readFile(new URL('./public-firebase.json',import.meta.url)));
  const auth=getAuth(initializeApp({projectId:project},'window-owner-trial'));
  const iap=new OAuth2Client();
  const platform=new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});
  const closerOrigin=env.RAYTECH_RECURRING_CLOSER_ORIGIN;
  if(closerOrigin){
    const closer=new URL(closerOrigin);
    if(closer.origin!==closerOrigin||closer.protocol!=='https:'||
      !closer.hostname.startsWith('raytech-monitor-production-window-closer-')||
      !closer.hostname.endsWith('.run.app'))throw Error('INVALID_CLOSER_ORIGIN');
  }
  async function cloudRequest(uri,options={}){
    const parsed=new URL(uri);
    if(parsed.protocol!=='https:'||!['run.googleapis.com','cloudscheduler.googleapis.com','storage.googleapis.com','storage.googleapis.com'].includes(parsed.hostname))
      throw Error('CLOUD_DESTINATION_DENIED');
    const client=await platform.getClient();
    const response=await client.request({url:uri,method:options.method||'GET',data:options.body,
      headers:options.headers,timeout:3500,validateStatus:()=>true});
    return {ok:response.status>=200&&response.status<300,status:response.status,json:async()=>response.data};
  }
  const store=createWindowStore(async (uri,options)=>{
    const parsed=new URL(uri);
    if(parsed.hostname!=='storage.googleapis.com'||
       !parsed.pathname.startsWith('/storage/v1/b/raytech-3d-monitor-prod-read-quota/o/')&&
       !parsed.pathname.startsWith('/upload/storage/v1/b/raytech-3d-monitor-prod-read-quota/o'))
      throw Error('WINDOW_STORE_DESTINATION_DENIED');
    return cloudRequest(uri,options);
  });
  async function ownDocument(token,uid,collection,fields){
    const name='projects/'+project+'/databases/(default)/documents/'+collection+'/'+uid;
    const masks=new URLSearchParams(fields.map(field=>['mask.fieldPaths',field]));
    const response=await fetch('https://firestore.googleapis.com/v1/'+name+'?'+masks,{
      headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(2500)
    });
    if(response.status===403||response.status===404)return null;
    if(!response.ok)throw Error('PROFILE_LOOKUP');
    const doc=await response.json();
    if(doc.name!==name)throw Error('PROFILE_MISMATCH');
    return doc.fields;
  }
  async function readRole(token,uid){
    const [role,account]=await Promise.all([
      ownDocument(token,uid,'raytechAdminRolesV334',['role','active']),
      ownDocument(token,uid,'raytechAccountsV334',['uid','blocked'])
    ]);
    return role?.active?.booleanValue===true&&account?.uid?.stringValue===uid&&account.blocked?.booleanValue===false
      ?role.role?.stringValue:null;
  }
  const iam={
    async readService(resource){
      if(resource!==gateway)throw Error('INVALID_RESOURCE');
      const response=await cloudRequest('https://run.googleapis.com/v2/'+resource);
      if(!response.ok)throw Error('GATEWAY_READ_FAILED');
      return response.json();
    },
    async getIamPolicy(resource){
      if(resource!==gateway)throw Error('INVALID_RESOURCE');
      const response=await cloudRequest('https://run.googleapis.com/v2/'+resource+':getIamPolicy?options.requestedPolicyVersion=3');
      if(!response.ok)throw Error('GATEWAY_POLICY_READ_FAILED');
      return response.json();
    },
    async setIamPolicy(resource,policy){
      if(resource!==gateway)throw Error('INVALID_RESOURCE');
      const response=await cloudRequest('https://run.googleapis.com/v2/'+resource+':setIamPolicy',{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({policy})});
      if(!response.ok){const error=Error('IAM_POLICY_WRITE');error.code=response.status===409?409:response.status;throw error;}
      return response.json();
    }
  };
  const lifecycle=createGatewayLifecycle({store,iam,
    privateProofMember:openEnabled?undefined:'serviceAccount:raytech-mon-gw-revert@raytech-3d.iam.gserviceaccount.com',
    publicWindows:openEnabled});
  const confirmScheduler=createRecurringClosureCheck({
    closerOrigin,
    getJob:async name=>{
      if(name!==sweepJob)throw Error('INVALID_SCHEDULER_JOB');
      const response=await cloudRequest('https://cloudscheduler.googleapis.com/v1/'+name);
      if(!response.ok)throw Error('SCHEDULER_UNAVAILABLE');
      return response.json();
    }
  });
  const historyQuery=historyQueryEnabled?createOwnerHistoryProxy({
    gatewayOrigin:env.RAYTECH_MONITOR_GATEWAY_ORIGIN,
    readWindow:async()=>{
      const {record}=await store.read();
      if(!await confirmScheduler({job:sweepJob}))throw Error('CLOSER_UNHEALTHY');
      return record;
    }
  }):undefined;
  const ownerControl=createWindowController({
    verifyToken:(token,checkRevoked)=>auth.verifyIdToken(token,checkRevoked),
    readRole:(uid,token)=>readRole(token,uid),
    store,
    closer:{arm:async()=>{},confirm:confirmScheduler,close:plan=>lifecycle.close(plan)},
    ingress:lifecycle,
    recurringClosure:{job:sweepJob,confirm:confirmScheduler},
    singleUse:openEnabled,
    allowRearm:rearmEnabled
  });
  let selfTestActive=false;
  const verifyDelegation=delegationTestEnabled?async()=>{
    if(selfTestActive)throw Error('SELF_TEST_ALREADY_RUNNING');
    selfTestActive=true;
    try{
      const runPermissions=async(resource,permissions)=>{
        const allowed=new Set([
          gateway,
          'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-admin',
          'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-window-closer',
          'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-window-controller'
        ]);
        if(!allowed.has(resource))throw Error('IAM_TEST_RESOURCE_DENIED');
        const response=await cloudRequest('https://run.googleapis.com/v2/'+resource+':testIamPermissions',{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({permissions})});
        if(!response.ok)throw Error('IAM_TEST_UNAVAILABLE');
        return (await response.json()).permissions||[];
      };
      const readQuotaObject=async()=>{
        const response=await cloudRequest('https://storage.googleapis.com/storage/v1/b/raytech-3d-monitor-prod-read-quota/o/control%2Fcurrent.json');
        return response.status;
      };
      const restorePolicy=async policy=>{
        const response=await iam.setIamPolicy(gateway,policy);
        return response;
      };
      const deleteWindowObject=async generation=>{
        if(!/^[1-9]\d*$/.test(generation))throw Error('INVALID_WINDOW_GENERATION');
        const response=await cloudRequest('https://storage.googleapis.com/storage/v1/b/raytech-3d-monitor-prod-read-quota/o/control%2Fon-demand-window-v1.json?ifGenerationMatch='+generation,{method:'DELETE'});
        if(response.status!==204&&response.status!==404)throw Error('WINDOW_CLEANUP_FAILED');
      };
      const run=createDelegationSelfTest({store,lifecycle,runPermissions,readQuotaObject,restorePolicy,deleteWindowObject});
      await run();
      console.info(JSON.stringify({event:'window_delegation_selftest',outcome:'pass'}));
    }catch(error){
      const message=String(error?.message||'');
      const reason=/^[A-Z][A-Z0-9_]{0,63}$/.test(message)?message:'INTERNAL';
      console.warn(JSON.stringify({event:'window_delegation_selftest',outcome:'blocked',reason}));
      throw error;
    }finally{selfTestActive=false;}
  }:undefined;
  const openWindow=openEnabled?async({session,token})=>ownerControl({
    origin:'https://matos40.github.io',token,action:'open'
  }):undefined;
  const rearmWindow=rearmEnabled?async({session,token})=>ownerControl({
    origin:'https://matos40.github.io',token,action:'rearm'
  }):undefined;
  handle=createIapStatusHandler({
    origin,ownerEmail,firebase,clientScript:await readFile(new URL('./iap-trial.mjs',import.meta.url),'utf8'),
    verifyIap:async assertion=>{
      const {pubkeys}=await iap.getIapPublicKeys();
      return (await iap.verifySignedJwtWithCertsAsync(assertion,pubkeys,audience,['https://cloud.google.com/iap'])).getPayload();
    },
    verifyFirebase:(token,checkRevoked)=>auth.verifyIdToken(token,checkRevoked),
    readRole,
    verifyDelegation,
    openWindow,
    rearmWindow,
    historyQuery,
    readState:async()=>{
      const {record}=await store.read();
      if(record?.state==='open'){
        if(!Number.isSafeInteger(record.deadline)||record.deadline<=Date.now())return 'unavailable';
        if(!await confirmScheduler({job:sweepJob})){
          console.warn(JSON.stringify({event:'recurring_scheduler_check',healthy:false}));
          return 'unavailable';
        }
        return 'window_open';
      }
      if(record&&record.state!=='closed')return 'unavailable';
      if(!closerOrigin)return 'protected';
      if(!await confirmScheduler({job:sweepJob})){
        console.warn(JSON.stringify({event:'recurring_scheduler_check',healthy:false}));
        return 'unavailable';
      }
      console.info(JSON.stringify({event:'recurring_scheduler_check',healthy:true}));
      return 'scheduler_confirmed';
    }
  });
}
createServer({requestTimeout:8000,headersTimeout:4000},async(req,res)=>{
  try{
    const isHistoryQuery=req.method==='POST'&&req.url==='/api/history-query';
    const declaredLength=Number(req.headers['content-length']||0);
    if(!Number.isSafeInteger(declaredLength)||declaredLength<0||declaredLength>256){res.writeHead(413).end();return;}
    let body;
    if(isHistoryQuery){
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>256){res.writeHead(413).end();return;}chunks.push(chunk);}
      body=Buffer.concat(chunks);
    }else if(req.headers['transfer-encoding']||declaredLength>0){res.writeHead(413).end();return;}
    const path=req.url;
    if(typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')){
      res.writeHead(400).end();return;
    }
    const response=await handle(new Request((origin||'https://disabled.invalid')+path,{
      method:req.method,headers:req.headers,...(isHistoryQuery?{body:body||Buffer.alloc(0)}:{})
    }));
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }catch{
    res.writeHead(503).end();
  }
}).listen(Number(env.PORT||8080),'0.0.0.0');


