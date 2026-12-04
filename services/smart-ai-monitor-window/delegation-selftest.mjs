import {randomUUID} from 'node:crypto';
import {gateway} from './controller.mjs';

const expectedRunPermissions=['run.services.get','run.services.getIamPolicy','run.services.setIamPolicy'];
const canonicalBindings=bindings=>bindings.filter(binding=>!(binding.role==='roles/run.invoker'&&
  binding.condition?.title==='MonitorWindowFence')).map(binding=>JSON.stringify({
    ...binding,members:[...(binding.members||[])].sort()
  })).sort();

export function createDelegationSelfTest({store,lifecycle,runPermissions,readQuotaObject,restorePolicy,deleteWindowObject,now=Date.now}) {
  return async()=>{
    const initial=await store.read();
    if(initial.record!==null)throw Error('WINDOW_STATE_NOT_EMPTY');
    const target=await lifecycle.read(gateway);
    if(target.public!==false||!target.uid||!target.etag)throw Error('GATEWAY_NOT_PRIVATE');
    const permitted=await runPermissions(gateway,expectedRunPermissions);
    if(JSON.stringify([...permitted].sort())!==JSON.stringify([...expectedRunPermissions].sort()))
      throw Error('GATEWAY_PERMISSIONS_MISMATCH');
    for(const resource of [
      'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-admin',
      'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-window-closer',
      'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-window-controller'
    ]){
      const denied=await runPermissions(resource,expectedRunPermissions);
      if(denied.length!==0)throw Error('CROSS_SERVICE_PERMISSION');
    }
    if(await readQuotaObject()!==403)throw Error('QUOTA_OBJECT_NOT_DENIED');

    const id=randomUUID();
    const started=now();
    const plan={id,state:'arming',resource:gateway,uid:target.uid,etag:target.etag,
      deadline:started+10*60_000,nextOpen:started+30*60_000};
    let created=false;
    let savedPolicy=false;
    try{
      if(!await store.replace(initial.generation,plan))throw Error('WINDOW_CREATE_CONFLICT');
      created=true;
      const createdState=await store.read();
      if(createdState.record?.id!==id||createdState.record.state!=='arming'||createdState.generation===initial.generation)
        throw Error('WINDOW_CREATE_UNVERIFIED');
      if(await store.replace(initial.generation,{...plan,state:'opening'}))throw Error('WINDOW_CAS_NOT_ENFORCED');

      const preparedEtag=await lifecycle.prepare(plan);
      const prepared=await lifecycle.read(gateway);
      const fence=prepared.policy.bindings.find(binding=>binding.role==='roles/run.invoker'&&
        binding.condition?.title==='MonitorWindowFence'&&binding.condition?.expression==='false'&&
        binding.condition?.description==='prepared-'+id);
      if(!fence||prepared.public||prepared.etag===plan.etag||preparedEtag!==prepared.etag)
        throw Error('NONPUBLIC_IAM_TEST_FAILED');
      try{await lifecycle.prepare(plan);throw Error('STALE_IAM_OPERATION_ACCEPTED');}
      catch(error){if(error.message!=='PREPARE_FENCED')throw error;}

      await lifecycle.close({id,scheduled:false});
      await lifecycle.close({id,scheduled:false});
      const closed=await store.read();
      const closedGateway=await lifecycle.read(gateway);
      if(closed.record?.id!==id||closed.record.state!=='closed'||closedGateway.public||
        closedGateway.policy.bindings.some(binding=>binding.condition?.description==='prepared-'+id))
        throw Error('NONPUBLIC_IAM_CLEANUP_FAILED');
      savedPolicy=true;
      return {ok:true};
    }finally{
      if(created){
        const current=await store.read();
        const policy=await lifecycle.read(gateway);
        if(policy.public)throw Error('GATEWAY_PUBLIC_DURING_TEST');
        const {uid,etag,policy:currentPolicy}=policy;
        if(uid!==target.uid)throw Error('GATEWAY_REPLACED_DURING_TEST');
        if(JSON.stringify(canonicalBindings(currentPolicy.bindings))!==JSON.stringify(canonicalBindings(target.policy.bindings)))
          throw Error('GATEWAY_POLICY_DRIFT');
        await restorePolicy({...currentPolicy,version:3,etag,bindings:target.policy.bindings});
        const restored=await lifecycle.read(gateway);
        if(restored.uid!==target.uid||restored.public||
          JSON.stringify(restored.policy.bindings)!==JSON.stringify(target.policy.bindings))
          throw Error('GATEWAY_POLICY_RESTORE_FAILED');
        if(current.record?.id!==id)throw Error('WINDOW_GENERATION_CHANGED_DURING_TEST');
        await deleteWindowObject(current.generation);
        if((await store.read()).record!==null)throw Error('WINDOW_OBJECT_CLEANUP_FAILED');
      }
      if(!savedPolicy){
        const finalPolicy=await lifecycle.read(gateway);
        if(finalPolicy.public)throw Error('GATEWAY_PUBLIC_DURING_TEST');
      }
    }
  };
}
