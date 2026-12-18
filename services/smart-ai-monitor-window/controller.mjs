import {randomUUID} from 'node:crypto';

export const gateway = 'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-gateway';
const minute = 60_000;
function safeReason(error){const code=error?.code;if(Number.isInteger(code)&&code>=400&&code<=599)return `HTTP_${code}`;const message=typeof error?.message==='string'?error.message:'';return /^[A-Z][A-Z0-9_]{0,63}$/.test(message)?message:'INTERNAL';}

// The store must implement durable generation-based compare-and-swap.
// The closer must remain effective across controller and gateway restarts.
export function createWindowController({verifyToken, readRole, store, closer, ingress, recurringClosure, singleUse = false, allowRearm = false, now = Date.now, logger = entry => console.warn(JSON.stringify(entry))}) {
  return async function control({origin, token, action}) {
    if (origin !== 'https://matos40.github.io' || !['status', 'open', 'close', 'rearm'].includes(action)) {
      return {status: 403};
    }
    let session;
    try {
      session = await verifyToken(token, true);
    } catch {
      return {status: 401};
    }
    if (session?.aud !== 'raytech-cg-producao' ||
        session.iss !== 'https://securetoken.google.com/raytech-cg-producao' || !session.uid) {
      return {status: 401};
    }
    let phase='owner_role';
    const fail=(stage,reason)=>{try{logger({event:'monitor_window_failure',action,stage,reason});}catch{}return {status:503};};
    try {
      const role = await readRole(session.uid, token);
      if (role !== 'owner' && !(action === 'status' && role === 'admin')) return {status: 403};
      const timestamp = now();
      if ((action === 'open' || action === 'rearm') && (!Number.isSafeInteger(session.auth_time) ||
          timestamp - session.auth_time * 1000 > 5 * minute ||
          session.auth_time * 1000 > timestamp)) return {status: 401};

      phase='window_record_read';
      const {generation, record} = await store.read();
      if (action === 'status') {
        if (!record) return {status: 200, state: 'protected'};
        const state = record.state === 'closed' ? 'protected' :
          record.deadline <= timestamp ? 'expired' : record.state;
        return {status: 200, state, deadline: record.deadline};
      }
      if (action === 'close') {
        if (!record || record.state === 'closed') return {status: 200, state: 'protected'};
        const closed = {...record, state: 'closing'};
        if (!await store.replace(generation, closed)) return {status: 409};
        await closer.close(closed);
        return {status: 200, state: 'protected'};
      }

      if (action === 'rearm') {
        if (!allowRearm || !singleUse) return {status: 404};
        const priorRearmCount = record?.rearmCount ?? 0;
        if (!record || record.state !== 'closed' || record.resource !== gateway ||
            record.nextOpen !== Number.MAX_SAFE_INTEGER || !Number.isSafeInteger(priorRearmCount) ||
            priorRearmCount < 0 || priorRearmCount >= 2) return {status: 409};
        phase='rearm_scheduler_check';
        if(ingress.canOpen!==true||!recurringClosure)return fail(phase,'CLOSER_UNAVAILABLE');
        if(!await recurringClosure.confirm({job:recurringClosure.job}))return fail(phase,'SCHEDULER_UNHEALTHY');
        phase='rearm_gateway_read';
        const target=await ingress.read(gateway);
        if(target.public!==false||!target.uid||!target.etag)return fail(phase,'GATEWAY_UNVERIFIED');
        const rearmed = {...record, id:randomUUID(), rearmedFrom:record.id, rearmCount:priorRearmCount + 1,
          rearmedAt:timestamp, rearmedBy:session.uid, nextOpen:timestamp + 30 * minute};
        phase='rearm_reservation_write';
        if (!await store.replace(generation, rearmed)) return {status:409};
        return {status:200, state:'rearmed', nextOpen:rearmed.nextOpen};
      }

      // An ambiguous or expired window retains its reservation until closure is verified.
      if (record && (record.state !== 'closed' || timestamp < record.nextOpen)) return {status: 409};
      phase='open_gate';
      if(ingress.canOpen!==true)return fail(phase,'OPEN_DISABLED');
      phase='open_gateway_read';
      const target=await ingress.read(gateway);
      if(target.public!==false||!target.uid||!target.etag)return fail(phase,'GATEWAY_UNVERIFIED');
      const plan = {
        id: randomUUID(), state: 'arming', resource: gateway, uid: target.uid,
        etag: target.etag, deadline: Math.floor((timestamp + 10 * minute) / minute) * minute,
        nextOpen: singleUse ? Number.MAX_SAFE_INTEGER : timestamp + 30 * minute,
        rearmCount:record?.rearmCount ?? 0
      };
      if(recurringClosure)plan.job=recurringClosure.job;
      phase='open_reservation_write';
      if (!await store.replace(generation, plan)) return {status: 409};
      try {
        phase='open_closure_arm';
        if (!recurringClosure) await closer.arm(plan);
        const armed = recurringClosure ? await recurringClosure.confirm(plan) : await closer.confirm(plan);
        if (!armed || now() >= plan.deadline - minute) throw Error('closure');
        phase='open_gateway_prepare';
        const openEtag = await ingress.prepare(plan);
        const opening = {...plan, state:'opening', openEtag};
        phase='open_reservation_transition';
        const pending = await store.read();
        if (pending.record?.id !== plan.id || pending.record.state !== 'arming') throw Error('window');
        if (!await store.replace(pending.generation, opening)) throw Error('window');
        phase='open_scheduler_recheck';
        if(recurringClosure&&(!await recurringClosure.confirm(opening)||now()>=opening.deadline-minute)){
          throw Error('closure');
        }
        phase='open_gateway_grant';
        await ingress.open(opening);
        phase='open_reservation_commit';
        const opened = await store.read();
        if (opened.record?.id !== plan.id || opened.record.state !== 'opening' ||
            !await store.replace(opened.generation, {...opening, state: 'open'})) throw Error('window');
        return {status: 200, state: 'open', deadline: plan.deadline};
      } catch(error){
        fail(phase,safeReason(error));
        try{phase='emergency_close';await closer.close(plan);}catch(closeError){fail(phase,safeReason(closeError));}
        return {status:503};
      }
    }catch(error){return fail(phase,safeReason(error));}
    }
  };
}
