import test from 'node:test';
import assert from 'node:assert/strict';
import {createWindowController} from './controller.mjs';
import {createRecurringClosureCheck,sweepJob,sweepPath,sweepCaller} from './expiry-sweep.mjs';
const clock=Date.UTC(2026,11,3,20), origin='https://closer.example.test';
const date=offset=>new Date(clock+offset).toISOString();
const healthy={name:sweepJob,state:'ENABLED',timeZone:'Etc/UTC',schedule:'* * * * *',
  status:{},lastAttemptTime:date(-30000),scheduleTime:date(30000),
  httpTarget:{uri:origin+sweepPath,httpMethod:'POST',oidcToken:{audience:origin,serviceAccountEmail:sweepCaller}}};

function setup(jobs,{advance=0,conflict=false}={}){
  let record=null,generation=0,now=clock,opens=0,reads=0;
  const confirm=createRecurringClosureCheck({getJob:async name=>{
    assert.equal(name,sweepJob);
    const result=jobs[Math.min(reads++,jobs.length-1)];
    if(result instanceof Error)throw result;
    return result;
  },closerOrigin:origin,now:()=>now});
  const control=createWindowController({
    now:()=>now,
    recurringClosure:{job:sweepJob,confirm},
    verifyToken:async()=>({uid:'owner',aud:'raytech-cg-producao',iss:'https://securetoken.google.com/raytech-cg-producao',auth_time:clock/1000}),
    readRole:async()=> 'owner',
    store:{
      read:async()=>({record,generation}),
      replace:async(expected,value)=>{
        if(conflict||expected!==generation)return false;
        generation++;record=value;return true;
      }
    },
    closer:{arm:async()=>assert.fail('recurring job must not be edited'),close:async()=>{}},
    ingress:{canOpen:true,read:async()=>({public:false,uid:'service',etag:'policy'}),
      prepare:async()=>{now+=advance;return 'pinned';},
      open:async()=>{opens++;}}
  });
  return {call:()=>control({origin:'https://matos40.github.io',token:'fixture',action:'open'}),opens:()=>opens,reads:()=>reads};
}
test('healthy exact job is checked twice before the opening path',async()=>{
  const f=setup([healthy]);
  assert.equal((await f.call()).status,200);
  assert.equal(f.reads(),2);assert.equal(f.opens(),1);
});
test('missing, paused, wrong destination or OIDC, unreadable or unhealthy job fails closed',async()=>{
  const candidates=[null,{...healthy,state:'PAUSED'},
    {...healthy,httpTarget:{...healthy.httpTarget,uri:'https://unrelated.test/'}},
    {...healthy,httpTarget:{...healthy.httpTarget,oidcToken:{...healthy.httpTarget.oidcToken,serviceAccountEmail:'wrong'}}},
    Error('read error'),{...healthy,status:{code:7}},{...healthy,status:undefined},
    {...healthy,lastAttemptTime:date(-121000)},{...healthy,scheduleTime:date(91000)}];
  for(const bad of candidates){
    const f=setup([bad]);assert.equal((await f.call()).status,503);assert.equal(f.opens(),0);
  }
});
test('late failure, expired reservation and generation conflict do not expose the gateway',async()=>{
  for(const [jobs,options,status] of [
    [[healthy,{...healthy,state:'PAUSED'}],{},503],
    [[healthy],{advance:601000},503],
    [[healthy],{conflict:true},409]
  ]){
    const f=setup(jobs,options);assert.equal((await f.call()).status,status);assert.equal(f.opens(),0);
  }
});
