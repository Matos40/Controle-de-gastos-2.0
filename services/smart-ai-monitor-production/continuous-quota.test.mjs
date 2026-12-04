import assert from 'node:assert/strict';
import {test} from 'node:test';
import {continuousService,createContinuousAdmission,verifyContinuousRuntime} from './continuous-quota.mjs';

const now=Date.parse('2026-12-02T14:00:00Z');
function state(value={period:'2026-12',enabled:true,used:0}) {
  let generation=1;
  return {
    read:async()=>({value:{...value},version:String(generation)}),
    replace:async(next,version)=>{
      if(version!==String(generation))return false;
      value={...next};generation++;return true;
    },
  };
}

test('independent instances share the persistent monthly ceiling',async()=>{
  const store=state();
  const make=()=>createContinuousAdmission({store,maxPosts:2,clock:()=>now});
  const outcomes=await Promise.all([make()(),make()(),make()()]);
  assert.deepEqual(outcomes.sort(),['admitted','admitted','exhausted']);
  assert.equal(await make()(),'exhausted');
  assert.equal((await store.read()).value.used,2);
});

test('restoring the monthly ceiling does not reset or refund persistent usage',async()=>{
  const store=state();
  const onePost=createContinuousAdmission({store,maxPosts:1,clock:()=>now});
  assert.equal(await onePost(),'admitted');
  assert.equal((await store.read()).value.used,1);
  createContinuousAdmission({store,maxPosts:100,clock:()=>now});
  assert.equal((await store.read()).value.used,1);
});

test('suspension conflicts with concurrent admission and closes subsequent requests',async()=>{
  const store=state();
  const raced={...store,replace:async(next,version)=>{
    await store.replace({...next,enabled:false,used:0},version);
    return store.replace(next,version);
  }};
  assert.equal(await createContinuousAdmission({store:raced,maxPosts:10,clock:()=>now})(),'closed');
  assert.deepEqual((await store.read()).value,{period:'2026-12',enabled:false,used:0});
});

test('old partitions, malformed settings and storage failure cannot admit a request',async()=>{
  for(const store of [state({period:'2026-11',enabled:true,used:0}),state({period:'2026-12',enabled:'yes',used:0}),
    {read:async()=>{throw Error('storage unavailable');}}]){
    assert.equal(await createContinuousAdmission({store,maxPosts:3,clock:()=>now})(),'unavailable');
  }
  assert.throws(()=>createContinuousAdmission({maxPosts:0}),/INVALID_MONTHLY_POST_LIMIT/);
});

test('continuous mode only accepts its service name and the dedicated project identity',async()=>{
  const transport=async url=>new Response(url.endsWith('/project-id')?'raytech-3d':'raytech-monitor-prod-read@raytech-3d.iam.gserviceaccount.com');
  await verifyContinuousRuntime(continuousService,transport);
  await assert.rejects(verifyContinuousRuntime('raytech-monitor-production-admin-trial',transport),/INVALID_CONTINUOUS_SERVICE/);
  await assert.rejects(verifyContinuousRuntime(continuousService,async()=>new Response('other')),/INVALID_TRIAL_IDENTITY/);
});
