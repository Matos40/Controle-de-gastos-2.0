import {createServer} from 'node:http';
import {initializeApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {Firestore} from '@google-cloud/firestore';
import {authProject,metricTarget,createHandler,createProductionReader} from './admin-read.mjs';

const enabled=process.env.RAYTECH_PRODUCTION_MONITOR_READ==='1';
const port=Number(process.env.PORT??8080);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('INVALID_PORT');
if(enabled&&['FIREBASE_AUTH_EMULATOR_HOST','FIRESTORE_EMULATOR_HOST','FIREBASE_CONFIG','GOOGLE_APPLICATION_CREDENTIALS']
  .some(key=>process.env[key]!==undefined))throw Error('INVALID_CLOUD_RUNTIME');

let verifyToken,readMetrics;
if(enabled){
  const auth=getAuth(initializeApp({projectId:authProject},'monitor-production-auth'));
  const db=new Firestore(metricTarget);
  const reader=createProductionReader({projectId:db.projectId,databaseId:db.databaseId,
    collection:path=>db.collection(path),getAll:(...refs)=>db.getAll(...refs)});
  verifyToken=(token,revocation)=>auth.verifyIdToken(token,revocation);
  readMetrics=reader;
}
createServer({requestTimeout:8000,headersTimeout:3000},createHandler({enabled,verifyToken,readMetrics})).listen(port,'0.0.0.0');
