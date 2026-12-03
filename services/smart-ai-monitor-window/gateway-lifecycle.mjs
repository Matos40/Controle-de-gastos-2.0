import {gateway} from './controller.mjs';

const fenceLabel = 'monitor-window-fence';

export function createGatewayLifecycle({store, cloudRun, now = Date.now}) {
  async function read(resource) {
    if (resource !== gateway) throw Error('INVALID_RESOURCE');
    const service = await cloudRun.read(gateway);
    if (service.name !== gateway || !service.uid || !service.etag ||
        typeof service.invokerIamDisabled !== 'boolean' || service.publicIam !== false) {
      throw Error('UNVERIFIED_GATEWAY');
    }
    return {...service, public: service.invokerIamDisabled};
  }

  async function open(plan) {
    const current = await store.read();
    if (current.record?.id !== plan.id || current.record.state !== 'opening' ||
        now() >= plan.deadline) throw Error('OPEN_FENCED');
    // An opener never refreshes its etag. Only closure can retry a conflict.
    await cloudRun.patch(gateway, {
      etag: plan.etag, uid: plan.uid, invokerIamDisabled: true,
      label: [fenceLabel, plan.id]
    });
  }

  async function close({id, scheduled = false}) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const {record, generation} = await store.read();
      if (!record || record.id !== id || record.state === 'closed') return;
      if (scheduled && now() < record.deadline) throw Error('TOO_EARLY');
      if (record.state !== 'closing') {
        if (!await store.replace(generation, {...record, state:'closing'})) continue;
      }

      const target = await read(record.resource);
      if (target.uid !== record.uid) throw Error('GATEWAY_REPLACED');
      const pending = await store.read();
      if (pending.record?.id !== id || pending.record.state === 'closed') return;
      const closedFence = 'closed-' + id;
      if (target.public || target.labels?.[fenceLabel] !== closedFence) {
        try {
          // Advancing the resource etag even when private fences an in-flight opener.
          await cloudRun.patch(gateway, {
            etag: target.etag, uid: target.uid, invokerIamDisabled: false,
            label: [fenceLabel, closedFence]
          });
        } catch (error) {
          if (error.code === 'ETAG_CONFLICT') continue;
          throw error;
        }
      }

      const verified = await read(gateway);
      if (verified.uid !== record.uid || verified.public ||
          verified.labels?.[fenceLabel] !== closedFence || verified.etag === record.etag) {
        throw Error('CLOSURE_UNVERIFIED');
      }
      const latest = await store.read();
      if (latest.record?.id !== id || latest.record.state === 'closed') return;
      if (latest.record.state !== 'closing') throw Error('UNEXPECTED_WINDOW_STATE');
      if (await store.replace(latest.generation,{...latest.record,state:'closed'})) return;
    }
    throw Error('CLOSURE_RETRY_EXHAUSTED');
  }

  return {read, open, close};
}
