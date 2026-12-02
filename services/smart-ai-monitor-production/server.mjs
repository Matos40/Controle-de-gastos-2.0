import {createServer} from 'node:http';
import {initializeApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {Firestore} from '@google-cloud/firestore';
import {authProject,metricTarget,createHandler,createProductionReader,trialBrowserOrigin} from './admin-read.mjs';

import {createStorageQuotaStore,createTrialQuota,trialWindow,verifyTrialRuntime} from './trial-quota.mjs';
import {createContinuousAdmission,verifyContinuousRuntime} from './continuous-quota.mjs';

const trial=process.env.RAYTECH_PRODUCTION_MONITOR_READ==='1';
const continuous=process.env.RAYTECH_PRODUCTION_MONITOR_CONTINUOUS==='1';
if(trial&&continuous)throw Error('CONFLICTING_MONITOR_MODES');
const enabled=trial||continuous;
const port=Number(process.env.PORT??8080);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('INVALID_PORT');
if(enabled&&['FIREBASE_AUTH_EMULATOR_HOST','FIRESTORE_EMULATOR_HOST','FIREBASE_CONFIG','GOOGLE_APPLICATION_CREDENTIALS']
  .some(key=>process.env[key]!==undefined))throw Error('INVALID_CLOUD_RUNTIME');

let verifyToken,readMetrics,admitPost,windowOpen,browserOrigin;
if(trial){
  const window=trialWindow(process.env.RAYTECH_MONITOR_TRIAL_ID,process.env.RAYTECH_MONITOR_TRIAL_START_UTC,
    process.env.RAYTECH_MONITOR_TRIAL_END_UTC);
  await verifyTrialRuntime(process.env.K_SERVICE);
  browserOrigin=trialBrowserOrigin(process.env.RAYTECH_MONITOR_TRIAL_BROWSER_ORIGIN);
  windowOpen=()=>Date.now()>=window.start&&Date.now()<window.end;
  admitPost=createTrialQuota({window,store:createStorageQuotaStore(window)});
}
if(continuous){
  await verifyContinuousRuntime(process.env.K_SERVICE);
  if(process.env.RAYTECH_MONITOR_TRIAL_BROWSER_ORIGIN!==undefined)throw Error('TRIAL_ORIGIN_IN_CONTINUOUS_MODE');
  admitPost=createContinuousAdmission({maxPosts:Number(process.env.RAYTECH_MONITOR_MONTHLY_POST_LIMIT)});
}
if(enabled){
  const auth=getAuth(initializeApp({projectId:authProject},'monitor-production-auth'));
  const db=new Firestore(metricTarget);
  const reader=createProductionReader({projectId:db.projectId,databaseId:db.databaseId,
    collection:path=>db.collection(path),getAll:(...refs)=>db.getAll(...refs)});
  verifyToken=(token,revocation)=>auth.verifyIdToken(token,revocation);
  readMetrics=reader;
}
createServer({requestTimeout:8000,headersTimeout:3000},createHandler({enabled,verifyToken,readMetrics,admitPost,windowOpen,browserOrigin})).listen(port,'0.0.0.0');
