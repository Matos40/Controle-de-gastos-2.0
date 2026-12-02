import {createServer} from 'node:http';
import {initializeApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {authProject} from './admin-read.mjs';
import {createGatewayHandler,verifyGatewayRuntime} from './gateway.mjs';

const env=process.env;
const port=Number(env.PORT??8080);
const enabled=env.RAYTECH_PRODUCTION_MONITOR_GATEWAY==='1';
if(!Number.isInteger(port)||port<1||port>65535||
  ['GOOGLE_APPLICATION_CREDENTIALS','FIREBASE_CONFIG','FIREBASE_AUTH_EMULATOR_HOST','FIRESTORE_EMULATOR_HOST']
    .some(key=>env[key]!==undefined))throw Error('INVALID_GATEWAY_ENVIRONMENT');
let verifyToken;
if(enabled){
  await verifyGatewayRuntime(env.K_SERVICE);
  const auth=getAuth(initializeApp({projectId:authProject},'production-monitor-gateway'));
  verifyToken=(token,revocation)=>auth.verifyIdToken(token,revocation);
}
createServer({requestTimeout:8000,headersTimeout:3000},
  createGatewayHandler({enabled,verifyToken})).listen(port,'0.0.0.0');
