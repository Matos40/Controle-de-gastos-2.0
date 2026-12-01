import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHandler,endpoint,officialOrigin} from './admin-read.mjs';
import {createStorageQuotaStore,createTrialQuota,quotaBucket,trialService,trialWindow,verifyTrialRuntime} from './trial-quota.mjs';
import {shutdownPlan} from './trial-shutdown.mjs';

const id='1fe616dd-d1e7-4e17-ae1e-673fedf4e1af';
const window=trialWindow(id,'2026-12-01T12:00:00Z','2026-12-01T12:20:00Z');
const now=window.start+1000;
const seed={id,startsAt:window.startsAt,expiresAt:window.expiresAt,used:0};

function storage(){
  let value={...seed},version=1;
  return {
    read:async()=>({value:{...value},version:String(version)}),
    replace:async (updated,expected)=>{
      if(expected!==String(version))return false;
      value=updated;
      version++;
      return true;
    },
    used:()=>value.used,
  };
}
function handlerCall(handler,{method='POST',origin=officialOrigin,url=endpoint,authorization}={}){
  const res={writeHead(status){this.status=status;},end(){}};
  return handler({method,headers:{origin,authorization},url},res).then(()=>res.status);
}

test('all POSTs consume the persistent quota before route, origin or token decisions',async()=>{
  const store=storage();
  const handler=()=>createHandler({enabled:true,admitPost:createTrialQuota({window,store,clock:()=>now})});
  const first=handler();
  assert.equal(await handlerCall(first,{method:'GET'}),405);
  assert.equal(await handlerCall(first,{origin:'https://foreign.example'}),403);
  assert.equal(await handlerCall(first,{url:'/unrelated'}),404);
  for(let i=0;i<8;i++)assert.equal(await handlerCall(i===0?first:handler()),401);
  assert.equal(store.used(),10);
  assert.equal(await handlerCall(handler()),429);
});

test('concurrent and restarted instances never reserve over ten admissions',async()=>{
  const store=storage();
  const instance=()=>createTrialQuota({window,store,clock:()=>now});
  const outcomes=await Promise.all(Array.from({length:20},()=>instance()()));
  assert.ok(outcomes.includes('admitted'));
  assert.ok(store.used()<=10);
  while(store.used()<10)assert.equal(await instance()(),'admitted');
  assert.equal(await instance()(),'exhausted');
  assert.equal(store.used(),10);
});

test('missing, malformed and ambiguous storage replies fail closed without auth',async()=>{
  let writes=0;
  const verifyToken=()=>assert.fail('authentication reached with no verified reservation');
  for(const store of [
    {read:async()=>{throw Error('storage offline');}},
    {read:async()=>({version:'1',value:{...seed,used:-1}})},
    {read:async()=>({version:'1',value:seed}),replace:async()=>{writes++;throw Error('ambiguous commit');}},
  ]){
    const handler=createHandler({enabled:true,admitPost:createTrialQuota({window,store,clock:()=>now}),verifyToken});
    assert.equal(await handlerCall(handler,{authorization:'Bearer fixture'}),503);
  }
  assert.equal(writes,1);
});

test('expiration is absolute across restarts and closes a reservation that finishes late',async()=>{
  const store=storage();
  let time=window.start-1;
  const instance=()=>createTrialQuota({window,store,clock:()=>time});
  assert.equal(await instance()(),'closed');
  time=window.end;
  assert.equal(await instance()(),'closed');
  assert.equal(store.used(),0);
  assert.throws(()=>trialWindow(id,window.startsAt,'2026-12-01T12:20:01Z'),/INVALID_TRIAL_WINDOW/);
  time=window.end-1;
  const late=createTrialQuota({window,clock:()=>time,store:{read:store.read,replace:async (...args)=>{
    const result=await store.replace(...args);
    time=window.end;
    return result;
  }}});
  assert.equal(await late(),'closed');
  assert.equal(store.used(),1);
  const closed=createHandler({enabled:true,windowOpen:()=>false,admitPost:()=>assert.fail('closed request consumed quota')});
  assert.equal(await handlerCall(closed,{method:'OPTIONS'}),410);
});

test('Cloud Storage updates only the dedicated object with the observed generation',async()=>{
  const calls=[];
  const store=createStorageQuotaStore(window,async (url,opts)=>{
    const target=new URL(url);
    assert.equal(opts.redirect,'error');
    if(target.hostname==='metadata.google.internal'){
      assert.equal(opts.headers['Metadata-Flavor'],'Google');
      return Response.json({access_token:'synthetic'});
    }
    assert.equal(target.hostname,'storage.googleapis.com');
    assert.equal(opts.headers.authorization,'Bearer synthetic');
    assert.ok(target.pathname.includes('/b/'+quotaBucket+'/o'));
    calls.push({target,opts});
    if(opts.method==='POST')return new Response(null,{status:412});
    if(target.searchParams.get('alt')==='media')return Response.json(seed);
    return Response.json({generation:'99999999999999999999'});
  });
  const {value,version}=await store.read(AbortSignal.timeout(1000));
  assert.deepEqual(value,seed);
  assert.equal(calls[1].target.searchParams.get('generation'),version);
  assert.equal(await store.replace({...seed,used:1},version,AbortSignal.timeout(1000)),false);
  assert.equal(calls[2].target.searchParams.get('ifGenerationMatch'),version);
  assert.equal(calls[2].target.searchParams.get('name'),'trials/'+id+'.json');
});

test('runtime identity and shutdown target exclude all other deployments',async()=>{
  const metadata=async url=>new Response(url.endsWith('/project-id')?'raytech-3d':'raytech-monitor-prod-read@raytech-3d.iam.gserviceaccount.com');
  await verifyTrialRuntime(trialService,metadata);
  await assert.rejects(verifyTrialRuntime('official-reader',metadata),/INVALID_TRIAL_SERVICE/);
  await assert.rejects(verifyTrialRuntime(trialService,async()=>new Response('other')),/INVALID_TRIAL_IDENTITY/);
  const uid='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const name='projects/raytech-3d/locations/us-central1/services/'+trialService;
  const service={name,uid,etag:'opaque+etag=',labels:{'raytech-monitor-trial':id}};
  const plan=shutdownPlan({window,service,expectedUid:uid,now});
  assert.equal(plan.job.schedule,'20 12 1 12 *');
  assert.equal(plan.firstDeleteUtc,'2026-12-01T12:20:00.000Z');
  assert.equal(new URL(plan.job.httpTarget.uri).pathname,'/v2/'+name);
  assert.equal(new URL(plan.immediateStop.uri).searchParams.get('etag'),service.etag);
  assert.equal(plan.job.httpTarget.httpMethod,'DELETE');
  const janitor='raytech-mon-prod-trial-stop@raytech-3d.iam.gserviceaccount.com';
  assert.equal(plan.job.httpTarget.oauthToken.serviceAccountEmail,janitor);
  assert.deepEqual(plan.binding.members,['serviceAccount:'+janitor]);
  assert.equal(plan.policyResource,name);
  assert.equal(plan.binding.condition.expression,'request.time < timestamp("2026-12-01T12:22:00.000Z")');
  assert.deepEqual(plan.rolePermissions,['run.services.delete']);
  assert.throws(()=>shutdownPlan({window,service,expectedUid:uid,now:window.end}),/INVALID_TRIAL_SHUTDOWN_TARGET/);
  for(const wrong of [{...service,name:name.replace(trialService,'raytech-smart-ai-hml-invoice')},
    {...service,uid:'replacement'},{...service,labels:{}},{...service,etag:''}])
    assert.throws(()=>shutdownPlan({window,service:wrong,expectedUid:uid,now}),/INVALID_TRIAL_SHUTDOWN_TARGET/);
  const partialMinute=trialWindow(id,'2026-12-01T12:00:01.000Z','2026-12-01T12:20:01.000Z');
  const rounded=shutdownPlan({window:partialMinute,service,expectedUid:uid,now:partialMinute.start});
  assert.equal(rounded.appCutoffUtc,'2026-12-01T12:20:01.000Z');
  assert.equal(rounded.firstDeleteUtc,'2026-12-01T12:21:00.000Z');
  assert.equal(rounded.job.schedule,'21 12 1 12 *');
  assert.throws(()=>shutdownPlan({window:partialMinute,service,expectedUid:uid,now:partialMinute.end}),/INVALID_TRIAL_SHUTDOWN_TARGET/);
});
