import assert from 'node:assert/strict';
import test from 'node:test';
import {createDelegationSelfTest} from './delegation-selftest.mjs';
import {gateway} from './controller.mjs';

const perms=['run.services.get','run.services.getIamPolicy','run.services.setIamPolicy'];

test('delegation trial uses CAS, only a non-public marker, denies quota access, and cleans its reservation',async()=>{
  let record=null,generation='0',policyBindings=[{role:'roles/run.invoker',members:['serviceAccount:legacy@example.test']}];
  let etag='before',seenQuota=false,deletedGeneration=null;
  const store={
    read:async()=>({record,generation}),
    replace:async(expected,value)=>{
      if(expected!==generation)return false;
      record=structuredClone(value);generation=String(Number(generation)+1);return true;
    }
  };
  const lifecycle={
    read:async resource=>{
      assert.equal(resource,gateway);
      return {public:false,uid:'fixed-uid',etag,policy:{version:3,etag,bindings:structuredClone(policyBindings)}};
    },
    prepare:async plan=>{
      assert.equal(record.id,plan.id);assert.equal(record.state,'arming');
      if(plan.etag!==etag)throw Error('PREPARE_FENCED');
      policyBindings.push({role:'roles/run.invoker',members:['serviceAccount:raytech-mon-gw-revert@raytech-3d.iam.gserviceaccount.com'],
        condition:{title:'MonitorWindowFence',expression:'false',description:'prepared-'+plan.id}});
      etag='prepared';return etag;
    },
    close:async({id})=>{
      assert.equal(record.id,id);record={...record,state:'closed'};generation=String(Number(generation)+1);
      policyBindings=policyBindings.filter(b=>b.condition?.description!=='prepared-'+id);
      policyBindings.push({role:'roles/run.invoker',members:['serviceAccount:raytech-mon-gw-revert@raytech-3d.iam.gserviceaccount.com'],
        condition:{title:'MonitorWindowFence',expression:'false',description:'closed-'+id}});
      etag='closed';
    }
  };
  const run= createDelegationSelfTest({
    store,lifecycle,
    runPermissions:async(resource,requested)=>{
      assert.deepEqual(requested,perms);
      return resource===gateway?perms:[];
    },
    readQuotaObject:async()=>{seenQuota=true;return 403;},
    restorePolicy:async policy=>{policyBindings=structuredClone(policy.bindings);etag='restored';},
    deleteWindowObject:async expected=>{assert.equal(expected,generation);deletedGeneration=expected;record=null;generation='0';}
  });
  assert.deepEqual(await run(),{ok:true});
  assert.equal(seenQuota,true);
  assert.equal(record,null);
  assert.ok(deletedGeneration);
  assert.equal(etag,'restored');
  assert.deepEqual(policyBindings,[{role:'roles/run.invoker',members:['serviceAccount:legacy@example.test']}]);
});

test('delegation trial fails closed if quota object is readable and leaves gateway private',async()=>{
  let record=null,generation='0';
  const store={read:async()=>({record,generation}),replace:async()=>{throw Error('unexpected write');}};
  const lifecycle={read:async()=>({public:false,uid:'uid',etag:'etag',policy:{bindings:[]}})};
  const run=createDelegationSelfTest({store,lifecycle,runPermissions:async(resource)=>resource===gateway?perms:[],
    readQuotaObject:async()=>200,restorePolicy:async()=>{},deleteWindowObject:async()=>{}});
  await assert.rejects(run(),/QUOTA_OBJECT_NOT_DENIED/);
  assert.equal(record,null);
});
