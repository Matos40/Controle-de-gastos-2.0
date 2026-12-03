import {gateway} from './controller.mjs';

const role = 'roles/run.invoker';
const markerTitle = 'MonitorWindowFence';
const markerMember = 'serviceAccount:raytech-mon-gw-revert@raytech-3d.iam.gserviceaccount.com';
const bindingKey = binding => JSON.stringify([
  binding.role, [...binding.members].sort(), binding.condition?.title,
  binding.condition?.expression, binding.condition?.description
]);
const hasBinding = (policy, binding) =>
  policy.bindings.some(candidate => bindingKey(candidate) === bindingKey(binding));
const fence = (id, phase) => ({
  role, members:[markerMember],
  condition:{title:markerTitle, expression:'false', description:phase + '-' + id}
});
const isMarker = binding => binding.role === role &&
  bindingKey(binding) === bindingKey(fence(
    binding.condition?.description?.split('-').slice(1).join('-'),
    binding.condition?.description?.split('-')[0]
  )) && /^(prepared|closed)-[a-z0-9-]+$/.test(binding.condition.description);
const isPublic = policy => policy.bindings.some(binding =>
  binding.members.some(member => member === 'allUsers' || member === 'allAuthenticatedUsers'));

export function createGatewayLifecycle({store, iam, now = Date.now, privateProofMember}) {
  // This adapter admits only the existing non-browser proof identity.
  if (privateProofMember && privateProofMember !== markerMember) throw Error('INVALID_PROOF_IDENTITY');
  const grant = plan => ({
    role, members:[markerMember],
    condition:{
      title:'MonitorWindowPrivateProof',
      expression:`request.time < timestamp("${new Date(plan.deadline).toISOString()}")`,
      description:plan.id
    }
  });

  async function read(resource) {
    if (resource !== gateway) throw Error('INVALID_RESOURCE');
    const service = await iam.readService(gateway);
    const response = await iam.getIamPolicy(gateway);
    const policy = {...response, bindings:response.bindings ?? []};
    if (service.name !== gateway || !service.uid || service.invokerIamDisabled === true ||
        !policy.etag || !Array.isArray(policy.bindings) || isPublic(policy)) {
      throw Error('UNVERIFIED_GATEWAY');
    }
    return {uid:service.uid, etag:policy.etag, public:false, policy};
  }

  function write(policy, bindings) {
    return iam.setIamPolicy(gateway, {...policy, version:3, bindings});
  }

  async function prepare(plan) {
    const current = await read(gateway);
    if (current.uid !== plan.uid || current.etag !== plan.etag) throw Error('PREPARE_FENCED');
    const {record} = await store.read();
    if (record?.id !== plan.id || record.state !== 'arming' || now() >= plan.deadline) {
      throw Error('PREPARE_FENCED');
    }
    await write(current.policy,[...current.policy.bindings.filter(binding => !isMarker(binding)),fence(plan.id,'prepared')]);
    const verified = await read(gateway);
    if (verified.uid !== plan.uid || !hasBinding(verified.policy,fence(plan.id,'prepared')) ||
        verified.etag === plan.etag) throw Error('PREPARE_UNVERIFIED');
    return verified.etag;
  }

  async function open(plan) {
    if (!privateProofMember) throw Error('GATEWAY_OPEN_DISABLED');
    const current = await read(gateway);
    const {record} = await store.read();
    if (record?.id !== plan.id || record.state !== 'opening' || !record.openEtag ||
        record.openEtag !== plan.openEtag || now() >= record.deadline ||
        current.uid !== record.uid || current.etag !== record.openEtag ||
        !hasBinding(current.policy,fence(record.id,'prepared'))) throw Error('OPEN_FENCED');
    const temporary = grant(record);
    // Exactly one write. A conflict cannot refresh the reserved etag.
    await write(current.policy,[...current.policy.bindings,temporary]);
    const verified = await read(gateway);
    if (verified.uid !== record.uid || !hasBinding(verified.policy,temporary)) throw Error('OPEN_UNVERIFIED');
  }

  async function close({id, scheduled = false}) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const {record, generation} = await store.read();
      if (!record || record.id !== id || record.state === 'closed') return;
      if (record.resource !== gateway) throw Error('INVALID_RESOURCE');
      if (scheduled && now() < record.deadline) throw Error('TOO_EARLY');
      if (record.state !== 'closing' &&
          !await store.replace(generation,{...record,state:'closing'})) continue;

      const current = await read(gateway);
      if (current.uid !== record.uid) throw Error('GATEWAY_REPLACED');
      const pending = await store.read();
      if (pending.record?.id !== id || pending.record.state !== 'closing') return;
      const prepared = fence(id,'prepared'), closed = fence(id,'closed'), temporary = grant(record);
      const keep = current.policy.bindings.filter(binding =>
        bindingKey(binding) !== bindingKey(prepared) && bindingKey(binding) !== bindingKey(temporary) &&
        !(isMarker(binding) && binding.condition.description.startsWith('closed-')));
      if (!hasBinding(current.policy,closed) || hasBinding(current.policy,temporary) ||
          hasBinding(current.policy,prepared)) {
        try {
          await write(current.policy,[...keep,closed]);
        } catch (error) {
          if (error.code === 409) continue;
          throw error;
        }
      }
      const verified = await read(gateway);
      if (verified.uid !== record.uid || !hasBinding(verified.policy,closed) ||
          hasBinding(verified.policy,temporary) || hasBinding(verified.policy,prepared) ||
          verified.etag === record.etag || verified.etag === record.openEtag) throw Error('CLOSURE_UNVERIFIED');
      const latest = await store.read();
      if (latest.record?.id !== id || latest.record.state === 'closed') return;
      if (latest.record.state !== 'closing') throw Error('UNEXPECTED_WINDOW_STATE');
      if (await store.replace(latest.generation,{...latest.record,state:'closed'})) return;
    }
    throw Error('CLOSURE_RETRY_EXHAUSTED');
  }

  return {read,prepare,open,close,canOpen:Boolean(privateProofMember)};
}
