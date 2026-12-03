import test from 'node:test';
import assert from 'node:assert/strict';
import {gateway} from './controller.mjs';
import {createGatewayLifecycle} from './gateway-lifecycle.mjs';

const identity='serviceAccount:raytech-mon-gw-revert@raytech-3d.iam.gserviceaccount.com';
const legitimate={role:'roles/run.invoker',members:['serviceAccount:existing@example.test'],
  condition:{title:'legitimate',expression:'true'}};

async function fixture(publicWindows = false) {
  let record={resource:gateway,id:'a',uid:'uid-1',etag:'0',deadline:100,state:'arming'};
  let generation=0, count=0, clock=1;
  const privateInvoker={role:'roles/run.invoker',members:['serviceAccount:existing-public-binding@example.test']};
  let policy={version:3,etag:'0',bindings:publicWindows?[legitimate,privateInvoker]:[legitimate]};
  const store={
    read:async()=>({record,generation}),
    replace:async(expected,value)=>{
      if(expected!==generation)return false;
      generation++;record=value;return true;
    }
  };
  const iam={
    readService:async()=>({name:gateway,uid:'uid-1'}),
    getIamPolicy:async()=>policy,
    setIamPolicy:async(resource,next)=>{
      assert.equal(resource,gateway);
      if(next.etag!==policy.etag)throw Object.assign(Error('conflict'),{code:409});
      policy={...next,etag:String(++count)};
    }
  };
  const create=()=>createGatewayLifecycle({store,iam,now:()=>clock,privateProofMember:publicWindows?undefined:identity,publicWindows});
  const openEtag=await create().prepare(record);
  await store.replace(generation,{...record,openEtag,state:'opening'});
  return {store,iam,create,privateInvoker,plan:record,expire:()=>{clock=100;},policy:()=>policy};
}

test('manual and automatic close invalidate a delayed IAM write',async()=>{
  const f=await fixture(), set=f.iam.setIamPolicy;
  let arrived,resume;
  const started=new Promise(resolve=>{arrived=resolve;});
  const blocked=new Promise(resolve=>{resume=resolve;});
  f.iam.setIamPolicy=async(resource,policy)=>{
    if(policy.bindings.some(b=>b.condition?.title==='MonitorWindowPrivateProof')){
      arrived();await blocked;
    }
    await set(resource,policy);
  };
  const opening=assert.rejects(f.create().open(f.plan),/conflict/);
  await started;
  f.expire();
  await Promise.all([f.create().close({id:'a'}),f.create().close({id:'a',scheduled:true})]);
  resume();
  await opening;
  assert.equal((await f.store.read()).record.state,'closed');
  assert.deepEqual(f.policy().bindings[0],legitimate);
  assert.equal(f.policy().bindings.length,2);
  assert.equal(f.policy().bindings[1].condition.expression,'false');
});

test('new instance closes after an ambiguous successful IAM write',async()=>{
  const f=await fixture(), set=f.iam.setIamPolicy;
  f.iam.setIamPolicy=async(resource,policy)=>{
    await set(resource,policy);
    if(policy.bindings.some(b=>b.condition?.title==='MonitorWindowPrivateProof'))throw Error('lost reply');
  };
  await assert.rejects(f.create().open(f.plan),/lost reply/);
  f.expire();
  await f.create().close({id:'a',scheduled:true});
  assert.deepEqual(f.policy().bindings[0],legitimate);
  assert.equal(f.policy().bindings.length,2);
});

test('an expired or old window cannot use a refreshed etag or close its successor',async()=>{
  const f=await fixture();
  f.expire();
  await assert.rejects(f.create().open(f.plan),/OPEN_FENCED/);
  await f.create().close({id:'a'});
  const {generation}=await f.store.read();
  await f.store.replace(generation,{...f.plan,id:'b',etag:f.policy().etag,state:'arming',deadline:200});
  const openEtag=await f.create().prepare((await f.store.read()).record);
  const next=await f.store.read();
  await f.store.replace(next.generation,{...next.record,openEtag,state:'opening',deadline:200});
  const policy=f.policy();
  await f.create().close({id:'a'});
  await assert.rejects(f.create().open({...f.plan,openEtag}),/OPEN_FENCED/);
  assert.deepEqual(f.policy(),policy);
});

test('failed closure state write prevents IAM mutation',async()=>{
  const f=await fixture();
  const policy=f.policy();
  f.store.replace=async()=>{throw Error('storage');};
  await assert.rejects(f.create().close({id:'a'}),/storage/);
  assert.deepEqual(f.policy(),policy);
});

test('public-window closer removes only the window invoker from the unconditional role',async()=>{
  const f=await fixture(true);
  await f.create().open(f.plan);
  const exposed=f.policy();
  assert.ok(exposed.bindings.some(binding=>binding.members.includes('allUsers')));
  await f.create().close({id:'a'});
  assert.deepEqual(f.policy().bindings.slice(0,2),[legitimate,f.privateInvoker]);
  assert.ok(f.policy().bindings.every(binding=>!binding.members.includes('allUsers')));
  assert.equal((await f.store.read()).record.state,'closed');
  await assert.rejects(f.iam.setIamPolicy(gateway,exposed),/conflict/);
});

test('public-window closer refuses public IAM that is unrelated to its reservation',async()=>{
  const f=await fixture(true);
  const p=f.policy();
  await f.iam.setIamPolicy(gateway,{...p,bindings:[
    ...p.bindings,{role:'roles/run.viewer',members:['allUsers']}
  ]});
  const unchanged=f.policy();
  await assert.rejects(f.create().close({id:'a'}),/UNOWNED_PUBLIC_ACCESS/);
  assert.deepEqual(f.policy(),unchanged);
});
