import test from 'node:test';
import assert from 'node:assert/strict';
import {gateway} from './controller.mjs';
import {createGatewayLifecycle} from './gateway-lifecycle.mjs';

function fixture() {
  const plan = {resource:gateway,id:'a',uid:'gateway-uid',etag:'0',deadline:100,state:'opening'};
  let record = plan, generation = 0, version = 0, time = 10;
  let service = {name:gateway,uid:plan.uid,etag:'0',invokerIamDisabled:false,publicIam:false,labels:{}};
  const store = {
    read:async()=>({record,generation}),
    replace:async(expected,value)=>{
      if(expected!==generation)return false;
      record=value;
      generation++;
      return true;
    }
  };
  const cloudRun = {
    read:async()=>service,
    patch:async(resource,p)=>{
      assert.equal(resource,gateway);
      if(p.etag!==service.etag)throw Object.assign(Error('conflict'),{code:'ETAG_CONFLICT'});
      service={...service,etag:String(++version),invokerIamDisabled:p.invokerIamDisabled,
        labels:{...service.labels,[p.label[0]]:p.label[1]}};
    }
  };
  const create=()=>createGatewayLifecycle({store,cloudRun,now:()=>time});
  return {plan,store,cloudRun,create,expire:()=>{time=100;}, service:()=>service};
}

test('rejects late open and completes scheduled fence',async()=>{
  const f=fixture();
  f.expire();
  await assert.rejects(f.create().open(f.plan),/OPEN_FENCED/);
  await f.create().close({id:'a',scheduled:true});
  assert.equal(f.service().invokerIamDisabled,false);
  assert.notEqual(f.service().etag,f.plan.etag);
});

test('manual and duplicate scheduled closure fence an already dispatched opener',async()=>{
  const f=fixture();
  const patch=f.cloudRun.patch;
  let resume, arrived;
  const blocked=new Promise(resolve=>{resume=resolve;});
  const started=new Promise(resolve=>{arrived=resolve;});
  f.cloudRun.patch=async(resource,p)=>{
    if(p.invokerIamDisabled){arrived();await blocked;}
    await patch(resource,p);
  };
  const opening=assert.rejects(f.create().open(f.plan),/conflict/);
  await started;
  f.expire();
  await Promise.all([f.create().close({id:'a'}),f.create().close({id:'a',scheduled:true})]);
  resume();
  await opening;
  assert.equal(f.service().invokerIamDisabled,false);
  assert.equal((await f.store.read()).record.state,'closed');
});

test('restart reconciles accepted opening with lost reply and retries one etag conflict',async()=>{
  const f=fixture();
  const patch=f.cloudRun.patch;
  let conflict=true;
  f.cloudRun.patch=async(resource,p)=>{
    if(!p.invokerIamDisabled&&conflict){
      conflict=false;
      await patch(resource,{...p,invokerIamDisabled:true,label:['unrelated','present']});
    }
    await patch(resource,p);
    if(p.invokerIamDisabled)throw Error('lost reply');
  };
  await assert.rejects(f.create().open(f.plan),/lost reply/);
  assert.equal(f.service().invokerIamDisabled,true);
  f.expire();
  await f.create().close({id:'a',scheduled:true});
  assert.equal(f.service().invokerIamDisabled,false);
  assert.equal(f.service().labels.unrelated,'present');
});

test('failed state write prevents closure mutation and old callback ignores later window',async()=>{
  const f=fixture();
  const replace=f.store.replace;
  f.store.replace=async()=>{throw Error('storage');};
  await assert.rejects(f.create().close({id:'a'}),/storage/);
  assert.equal(f.service().etag,'0');
  f.store.replace=replace;
  await f.create().close({id:'a'});
  const {generation}=await f.store.read();
  await f.store.replace(generation,{...f.plan,id:'b',etag:f.service().etag});
  const etag=f.service().etag;
  await f.create().close({id:'a'});
  assert.equal(f.service().etag,etag);
  assert.equal((await f.store.read()).record.id,'b');
});
