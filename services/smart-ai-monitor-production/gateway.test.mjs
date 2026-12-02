import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Readable} from 'node:stream';
import {authProject,endpoint,officialOrigin} from './admin-read.mjs';
import {createGatewayHandler,createPrivateMonitorClient,gatewayIdentity,gatewayService,privateMonitorOrigin,verifyGatewayRuntime} from './gateway.mjs';

const claims={aud:authProject,iss:'https://securetoken.google.com/'+authProject,sub:'operator',uid:'operator',
  email_verified:true,firebase:{sign_in_provider:'google.com'}};
const input={period:'2026-11',uids:['synthetic-client']};
const headers={origin:officialOrigin,authorization:'Bearer firebase.fake.id','content-type':'application/json'};
const unexpected=()=>assert.fail('unexpected auth or backend call');
async function call(handler,{hdr=headers,method='POST',url=endpoint,body=input}={}) {
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:hdr,method,url});
  const res={writeHead(status,headers){Object.assign(this,{status,headers});},end(value){this.body=value?JSON.parse(value):null;}};
  await handler(req,res);
  return res;
}

test('gateway accepts only the exact origin and explicitly allowed preflight',async()=>{
  const opts={verifyToken:unexpected,authorize:unexpected,forward:unexpected};
  assert.equal((await call(createGatewayHandler(opts))).status,404);
  const handler=createGatewayHandler({...opts,enabled:true});
  assert.equal((await call(handler,{hdr:{...headers,origin:'https://matos40.github.io.attacker.invalid'}})).status,403);
  assert.equal((await call(handler,{hdr:{origin:officialOrigin}})).status,401);
  const preflight={origin:officialOrigin,'access-control-request-method':'POST','access-control-request-headers':'authorization, content-type'};
  assert.equal((await call(handler,{hdr:preflight,method:'OPTIONS'})).status,204);
  assert.equal((await call(handler,{hdr:{...preflight,'access-control-request-headers':'x-serverless-authorization'},method:'OPTIONS'})).status,403);
  assert.equal((await call(handler,{hdr:{...preflight,'access-control-request-method':'GET'},method:'OPTIONS'})).status,403);
});

test('revoked, nonproduction and unauthorized sessions never reach the private Monitor',async()=>{
  for(const candidate of [null,{...claims,aud:'raytech-cg-homologacao'},{...claims,sub:'different'}]){
    const handler=createGatewayHandler({enabled:true,verifyToken:async(token,revocation)=>{
      assert.equal(token,'firebase.fake.id');assert.equal(revocation,true);
      if(!candidate)throw Error('revoked');
      return candidate;
    },authorize:unexpected,forward:unexpected});
    assert.equal((await call(handler)).status,401);
  }
  const handler=createGatewayHandler({enabled:true,verifyToken:async()=>claims,authorize:async (token,uid)=>{
    assert.equal(token,'firebase.fake.id');assert.equal(uid,'operator');return false;
  },forward:unexpected});
  assert.equal((await call(handler)).status,403);
});

test('workload token is issued for the exact private audience and travels in a separate header',async()=>{
  let calls=0;
  const forward=createPrivateMonitorClient(async (url,request)=>{
    ++calls;
    assert.equal(request.redirect,'error');
    if(calls===1){
      const target=new URL(url);
      assert.equal(target.origin,'http://metadata.google.internal');
      assert.equal(target.searchParams.get('audience'),privateMonitorOrigin);
      assert.equal(request.headers.Authorization,undefined);
      return new Response('workload.fake.id',{headers:{'Metadata-Flavor':'Google'}});
    }
    assert.equal(url,privateMonitorOrigin+endpoint);
    assert.deepEqual(JSON.parse(request.body),input);
    assert.equal(request.headers.Origin,officialOrigin);
    assert.equal(request.headers.Authorization,'Bearer firebase.fake.id');
    assert.equal(request.headers['X-Serverless-Authorization'],'Bearer workload.fake.id');
    return Response.json({scope:'admin',period:input.period,state:'absent',observed:{rows:[]}});
  });
  const gateway=createGatewayHandler({enabled:true,verifyToken:async()=>claims,authorize:async()=>true,forward});
  const result=await call(gateway,{hdr:{...headers,'x-serverless-authorization':'Bearer injected.token.claims'}});
  assert.equal(calls,2);
  assert.equal(result.status,200);
  assert.equal(result.headers['Access-Control-Allow-Origin'],officialOrigin);
  assert.equal(result.body.state,'absent');
  assert.doesNotMatch(JSON.stringify(result),/fake\.id|injected\.token/);
});

test('suspension and quota denials are preserved without retries or upstream error leakage',async()=>{
  for(const [status,error] of [[410,'TRIAL_CLOSED'],[429,'MONITOR_UNAVAILABLE']]){
    let calls=0;
    const gateway=createGatewayHandler({enabled:true,verifyToken:async()=>claims,authorize:async()=>true,
      forward:async()=>{++calls;return new Response('must not be forwarded',{status});}});
    const result=await call(gateway);
    assert.equal(result.status,status);
    assert.deepEqual(result.body,{error});
    assert.equal(calls,1);
    assert.equal((await call(gateway,{body:{...input,destination:'https://example.invalid'}})).status,400);
    assert.equal(calls,1);
  }
});

test('deployment is restricted to the gateway name, project and exclusive workload identity',async()=>{
  const transport=async url=>new Response(url.endsWith('/project-id')?'raytech-3d':gatewayIdentity,
    {headers:{'Metadata-Flavor':'Google'}});
  await verifyGatewayRuntime(gatewayService,transport);
  await assert.rejects(verifyGatewayRuntime('other-service',unexpected),/INVALID_GATEWAY_SERVICE/);
  await assert.rejects(verifyGatewayRuntime(gatewayService,async()=>new Response('wrong',{headers:{'Metadata-Flavor':'Google'}})),
    /INVALID_GATEWAY_IDENTITY/);
});
