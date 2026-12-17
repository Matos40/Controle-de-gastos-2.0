import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMonitorPage,monitorEndpoint} from '../js/productionV2/smartAdminMonitorClient.mjs';

const period=new Date().toISOString().slice(0,7);
const operator='owner-fixture',target='customer-fixture';
const session=()=>({uid:operator,getIdToken:async()=>'firebase-token-fixture'});
const absent=uids=>({scope:'admin',period,state:'absent',observed:{rows:uids.map(uid=>({uid,state:'absent'}))}});

test('sends one explicit query to the fixed endpoint with Firebase auth in the header',async()=>{
 const active=session();let request;
 const call=createMonitorPage({origin:'https://matos40.github.io',uid:operator,getSession:()=>active,transport:async(url,options)=>{request={url,options};return {ok:true,status:200,json:async()=>absent([target])};}});
 const result=await call(period,[target]);
 assert.equal(result.state,'absent');
 assert.equal(request.url,monitorEndpoint);
 assert.equal(request.options.method,'POST');
 assert.equal(request.options.credentials,'omit');
 assert.deepEqual(JSON.parse(request.options.body),{period,uids:[target]});
 assert.equal(request.options.headers.Authorization,'Bearer firebase-token-fixture');
});

test('denies unapproved origins and missing or changed sessions before sending',async()=>{
 let current=session(),calls=0;
 const make=origin=>createMonitorPage({origin,uid:operator,getSession:()=>current,transport:async()=>{calls++;}});
 assert.equal((await make('https://evil.example')(period,[target])).denied,true);
 current=null;
 assert.equal((await make('https://matos40.github.io')(period,[target])).denied,true);
 current=session();
 current.getIdToken=async()=>{current=null;return 'fixture-token';};
 assert.equal((await make('https://matos40.github.io')(period,[target])).denied,true);
 assert.equal(calls,0);
});

test('maps authorization, suspension and connection failures without inventing data',async()=>{
 const active=session();
 for(const [status,key] of [[401,'denied'],[403,'denied'],[410,'suspended']]){
  const call=createMonitorPage({origin:'https://matos40.github.io',uid:operator,getSession:()=>active,transport:async()=>({ok:false,status})});
  assert.equal((await call(period,[target]))[key],true);
 }
 const connection=createMonitorPage({origin:'https://matos40.github.io',uid:operator,getSession:()=>active,transport:async()=>{throw Error('fixture');}});
 assert.equal((await connection(period,[target])).connectionError,true);
 const invalid=createMonitorPage({origin:'https://matos40.github.io',uid:operator,getSession:()=>active,transport:async()=>({ok:true,status:200,json:async()=>({scope:'admin',period,state:'absent',observed:{rows:[{uid:'other-fixture',state:'absent'}]}})})});
 assert.equal((await invalid(period,[target])).unavailable,true);
});

test('rejects future periods and batches above twenty accounts',async()=>{
 const call=createMonitorPage({origin:'https://matos40.github.io',uid:operator,getSession:session,transport:async()=>{throw Error('must not send');}});
 assert.equal((await call('2099-12',[target])).unavailable,true);
 assert.equal((await call(period,Array.from({length:21},(_,i)=>'fixture-'+i))).unavailable,true);
});
