import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {initializeApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {GoogleAuth,OAuth2Client} from 'google-auth-library';
import {createIapStatusHandler} from './iap-status.mjs';
import {createRecurringClosureCheck,sweepJob} from './expiry-sweep.mjs';
import {createWindowStore} from './window-store.mjs';

const project='raytech-cg-producao';
const service='raytech-monitor-production-window-controller';
const audience='/projects/761761828111/locations/us-central1/services/'+service;
const env=process.env;
if(env.K_SERVICE!==service||['GOOGLE_APPLICATION_CREDENTIALS','FIREBASE_CONFIG','FIREBASE_AUTH_EMULATOR_HOST']
  .some(name=>env[name]!==undefined))throw Error('UNEXPECTED_RUNTIME');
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
  const adc=new GoogleAuth({scopes:['https://www.googleapis.com/auth/devstorage.read_only']});
  const closerOrigin=env.RAYTECH_RECURRING_CLOSER_ORIGIN;
  if(closerOrigin){
    const closer=new URL(closerOrigin);
    if(closer.origin!==closerOrigin||closer.protocol!=='https:'||
      !closer.hostname.startsWith('raytech-monitor-production-window-closer-')||
      !closer.hostname.endsWith('.run.app'))throw Error('INVALID_CLOSER_ORIGIN');
  }
  const platform=new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});
  const store=createWindowStore(async (uri,options)=>{
    if(options?.method)throw Error('READ_ONLY_RUNTIME');
    const client=await adc.getClient();
    const response=await client.request({url:uri,timeout:3500,validateStatus:()=>true});
    return {ok:response.status>=200&&response.status<300,status:response.status,json:async()=>response.data};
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
  handle=createIapStatusHandler({
    origin,ownerEmail,firebase,clientScript:await readFile(new URL('./iap-trial.mjs',import.meta.url),'utf8'),
    verifyIap:async assertion=>{
      const {pubkeys}=await iap.getIapPublicKeys();
      return (await iap.verifySignedJwtWithCertsAsync(assertion,pubkeys,audience,['https://cloud.google.com/iap'])).getPayload();
    },
    verifyFirebase:(token,checkRevoked)=>auth.verifyIdToken(token,checkRevoked),
    readRole:async(token,uid)=>{
      const [role,account]=await Promise.all([
        ownDocument(token,uid,'raytechAdminRolesV334',['role','active']),
        ownDocument(token,uid,'raytechAccountsV334',['uid','blocked'])
      ]);
      return role?.active?.booleanValue===true&&account?.uid?.stringValue===uid&&account.blocked?.booleanValue===false
        ?role.role?.stringValue:null;
    },
    readState:async()=>{
      const {record}=await store.read();
      if(record&&record.state!=='closed')return 'unavailable';
      if(!closerOrigin)return 'protected';
      const confirm=createRecurringClosureCheck({
        closerOrigin,
        getJob:async name=>{
          const client=await platform.getClient();
          const {data}=await client.request({url:'https://cloudscheduler.googleapis.com/v1/'+name,timeout:3500});
          return data;
        }
      });
      if(!await confirm({job:sweepJob})){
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
    // The state endpoint needs no request body.
    if(req.headers['transfer-encoding']||Number(req.headers['content-length']||0)>0){
      res.writeHead(413).end();return;
    }
    const path=req.url;
    if(typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')){
      res.writeHead(400).end();return;
    }
    const response=await handle(new Request((origin||'https://disabled.invalid')+path,{method:req.method,headers:req.headers}));
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }catch{
    res.writeHead(503).end();
  }
}).listen(Number(env.PORT||8080),'0.0.0.0');
