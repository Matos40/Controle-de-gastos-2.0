import assert from 'node:assert/strict';
import test from 'node:test';
import {createOwnerHistoryProxy,validateGatewayOrigin} from './history-proxy.mjs';

const now=Date.UTC(2026,11,8);
const gatewayOrigin='https://raytech-monitor-production-gateway-abc-uc.a.run.app';
const resource='projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-gateway';
const session={uid:'owner-fixture'};
const token='firebase-token-fixture';
const reservation={state:'open',resource,deadline:now+60_000};
const response=(status,body)=>({status,json:async()=>body});

test('gateway destination is fixed to the dedicated HTTPS Cloud Run service',()=>{
  assert.equal(validateGatewayOrigin(gatewayOrigin),gatewayOrigin);
  for(const value of ['http://raytech-monitor-production-gateway-abc-uc.a.run.app',
    'https://other-service-abc-uc.a.run.app','https://raytech-monitor-production-gateway-abc-uc.a.run.app.evil.test',
    gatewayOrigin+'/path'])assert.throws(()=>validateGatewayOrigin(value));
});

test('forwards exactly one request for the authenticated UID and strips UID and aggregates from response',async()=>{
  const calls=[];
  const query=createOwnerHistoryProxy({gatewayOrigin,now:()=>now,readWindow:async()=>reservation,
    fetchImpl:async(url,options)=>{
      calls.push({url,options});
      assert.deepEqual(JSON.parse(options.body),{period:'2026-12',scope:'self'});
      return response(200,{scope:'self',period:'2026-12',state:'unknown',observed:{
        rows:[{uid:session.uid,state:'unknown',requests:2,reads:2,completed:1,
          failed:0,pending:1,tokenState:'unknown'}]
      }});
    }});
  const result=await query({session,token,period:'2026-12'});
  assert.deepEqual(result,{status:200,body:{state:'present',period:'2026-12',observed:{requests:2,reads:2,
    completed:1,failed:0,pending:1,tokenState:'unknown'}}});
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,gatewayOrigin+'/api/workspaceInvoiceMonitorAdmin');
  assert.equal(calls[0].options.method,'POST');
  assert.equal(calls[0].options.redirect,'error');
  assert.equal(calls[0].options.headers.authorization,'Bearer '+token);
  assert.equal(calls[0].options.headers.origin,'https://matos40.github.io');
  assert.deepEqual(JSON.parse(calls[0].options.body),{period:'2026-12',scope:'self'});
  assert.equal(JSON.stringify(result).includes(session.uid),false);
});

test('closed, expired, or wrong-resource reservations never reach the gateway',async()=>{
  for(const window of [{...reservation,state:'closed'},{...reservation,deadline:now},{...reservation,resource:'other'}]){
    let calls=0;
    const query=createOwnerHistoryProxy({gatewayOrigin,now:()=>now,readWindow:async()=>window,
      fetchImpl:async()=>{calls++;return response(200,{});}});
    assert.equal((await query({session,token,period:'2026-12'})).status,410);
    assert.equal(calls,0);
  }
});

test('scheduler or persistent-state verification failure fails closed without forwarding',async()=>{
  let calls=0;
  const query=createOwnerHistoryProxy({gatewayOrigin,now:()=>now,readWindow:async()=>{throw Error('unavailable');},
    fetchImpl:async()=>{calls++;return response(200,{});}});
  await assert.rejects(query({session,token,period:'2026-12'}));
  assert.equal(calls,0);
});

test('absent data stays absent and tokens remain unknown instead of becoming zero',async()=>{
  const query=createOwnerHistoryProxy({gatewayOrigin,now:()=>now,readWindow:async()=>reservation,
    fetchImpl:async()=>response(200,{scope:'self',period:'2026-12',state:'absent',observed:{
      rows:[{uid:session.uid,state:'absent'}]
    }})});
  assert.deepEqual(await query({session,token,period:'2026-12'}),{status:200,body:{state:'absent',period:'2026-12'}});
});

test('ambiguous transport failure is not retried and is reported unknown',async()=>{
  let attempts=0;
  const query=createOwnerHistoryProxy({gatewayOrigin,now:()=>now,readWindow:async()=>reservation,
    fetchImpl:async()=>{attempts++;throw Error('network');}});
  assert.deepEqual(await query({session,token,period:'2026-12'}),{status:504,body:{state:'unknown'}});
  assert.equal(attempts,1);
});

test('malformed or cross-UID responses fail closed',async()=>{
  for(const row of [{uid:'other-user',state:'absent'},{uid:session.uid,state:'unknown',requests:-1}]){
    const query=createOwnerHistoryProxy({gatewayOrigin,now:()=>now,readWindow:async()=>reservation,
      fetchImpl:async()=>response(200,{scope:'self',period:'2026-12',observed:{rows:[row]}})});
    const result=await query({session,token,period:'2026-12'});
    assert.equal(result.status, row.uid===session.uid?200:502);
    if(result.status===200)assert.equal(result.body.state,'incomplete');
    assert.equal(JSON.stringify(result).includes('other-user'),false);
  }
});

test('the local single-flight guard blocks concurrent requests without forwarding twice',async()=>{
  let requests=0,release;
  const query=createOwnerHistoryProxy({gatewayOrigin,now:()=>now,readWindow:async()=>reservation,
    fetchImpl:async()=>{requests++;await new Promise(resolve=>{release=resolve;});return response(410,{});}});
  const first=query({session,token,period:'2026-12'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await query({session,token,period:'2026-12'})).status,429);
  release();
  assert.equal((await first).status,410);
  assert.equal(requests,1);
});

