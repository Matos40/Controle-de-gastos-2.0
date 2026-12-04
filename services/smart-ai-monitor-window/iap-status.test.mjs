import assert from 'node:assert/strict';
import test from 'node:test';
import {createIapStatusHandler} from './iap-status.mjs';

const origin='https://controller.example.test';
const owner='fixture-owner@example.test';
const project='raytech-cg-producao';

function fixture({role='owner',revoked=false,iapEmail=owner,sessionEmail=owner,age=10,openWindow,verifyDelegation}={}){
  const events=[];
  const handle=createIapStatusHandler({
    origin,ownerEmail:owner,now:()=>600000,openWindow,verifyDelegation,
    verifyIap:async assertion=>{
      assert.equal(assertion,'iap-test');
      return {email:iapEmail};
    },
    verifyFirebase:async(token,checkRevoked)=>{
      assert.equal(token,'firebase-test');
      assert.equal(checkRevoked,true);
      events.push('verify');
      if(revoked)throw Error('revoked');
      return {uid:'fixture',sub:'fixture',aud:project,iss:'https://securetoken.google.com/'+project,
        firebase:{sign_in_provider:'google.com'},email_verified:true,email:sessionEmail,auth_time:600-age};
    },
    readRole:async()=>role,
    readState:async()=>{events.push('state');return 'protected';}
  });
  const call=(headers={},method='POST',path='/api/window-status')=>handle(new Request(origin+path,{
    method,headers:{origin,'x-goog-iap-jwt-assertion':'iap-test','X-Raytech-Firebase-Authorization':'Bearer firebase-test',...headers}
  }));
  return {call,events};
}
test('only the current Owner session reaches protected state',async()=>{
  const f=fixture();
  assert.deepEqual(await (await f.call()).json(),{state:'protected'});
  assert.deepEqual(f.events,['verify','state']);
});

test('delegation self-test requires IAP, current Firebase Owner, and returns no credentials',async()=>{
  let checks=0;
  const events=[];
  const handle=createIapStatusHandler({
    origin,ownerEmail:owner,now:()=>600000,
    verifyIap:async()=>({email:owner}),
    verifyFirebase:async(token,checkRevoked)=>{
      assert.equal(checkRevoked,true);events.push('verify');
      return {uid:'fixture',sub:'fixture',aud:project,iss:'https://securetoken.google.com/'+project,
        firebase:{sign_in_provider:'google.com'},email_verified:true,email:owner,auth_time:599};
    },
    readRole:async()=> 'owner',readState:async()=>{events.push('state');return 'protected';},
    verifyDelegation:async()=>{checks++;events.push('delegation');return {token:'never-returned'};}
  });
  const request=(headers={})=>handle(new Request(origin+'/api/delegation-check',{method:'POST',headers:{
    origin,'x-goog-iap-jwt-assertion':'iap-test','X-Raytech-Firebase-Authorization':'Bearer firebase-test',...headers
  }}));
  assert.equal((await request({'x-goog-iap-jwt-assertion':''})).status,401);
  assert.equal(checks,0);
  const result=await request();
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{state:'delegation_verified'});
  assert.deepEqual(events,['verify','delegation']);
  assert.equal(checks,1);
});

test('delegation self-test refuses revoked, stale, and non-owner Firebase sessions',async()=>{
  for(const [options,expected] of [[{revoked:true},401],[{age:301},401],[{role:'admin'},403]]){
    let checks=0;
    const f=fixture({...options,verifyDelegation:async()=>{checks++;}});
    assert.equal((await f.call({},'POST','/api/delegation-check')).status,expected);
    assert.equal(checks,0);
    assert.ok(!f.events.includes('state'));
  }
});
test('rejects absent IAP, wrong origin, and anonymous preflight without reading state',async()=>{
  const f=fixture();
  assert.equal((await f.call({'x-goog-iap-jwt-assertion':''})).status,401);
  assert.equal((await f.call({origin:'https://foreign.example.test'})).status,403);
  assert.equal((await f.call({},'OPTIONS')).status,405);
  assert.deepEqual(f.events,[]);
});
test('rejects revoked, stale, non-Owner, and inconsistent identities',async()=>{
  for(const [options,expected] of [[{revoked:true},401],[{age:301},401],[{role:'admin'},403],
    [{iapEmail:'other@example.test'},403],[{sessionEmail:'other@example.test'},401]]){
    const f=fixture(options);
    assert.equal((await f.call()).status,expected);
    assert.ok(!f.events.includes('state'));
  }
});
test('status trial has no opening operation',async()=>{
  const f=fixture();
  assert.equal((await f.call({},'POST','/api/monitorWindow')).status,404);
  assert.deepEqual(f.events,[]);
});

test('page permits the Google API popup loader and separates Firebase credentials from IAP',async()=>{
  const f=fixture();
  const page=await f.call({},'GET','/');
  assert.match(page.headers.get('content-security-policy'),/script-src 'self' https:\/\/www\.gstatic\.com https:\/\/apis\.google\.com;/);
  const wrong=await f.call({'X-Raytech-Firebase-Authorization':'',Authorization:'Bearer firebase-test'});
  assert.equal(wrong.status,401);
  assert.deepEqual(f.events,[]);
});

test('opening action reaches only a freshly authenticated Owner and never returns a token',async()=>{
  let openings=0;
  const openWindow=async ({session})=>{
    assert.equal(session.uid,'fixture');openings++;
    return {status:200,deadline:900000,token:'must-not-return'};
  };
  for(const options of [{role:'admin'},{revoked:true},{age:301}]){
    const f=fixture({...options,openWindow});
    assert.ok([401,403].includes((await f.call({},'POST','/api/window-open')).status));
  }
  assert.equal(openings,0);
  const f=fixture({openWindow});
  const response=await f.call({},'POST','/api/window-open');
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{state:'open',deadline:900000});
  assert.equal(openings,1);
});
