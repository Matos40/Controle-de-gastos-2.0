import assert from 'node:assert/strict';
import test from 'node:test';
import {createWindowController, gateway} from './controller.mjs';

function fixture(options = {}) {
  let time = Date.UTC(2026, 11, 3, 12, 0, 21);
  let record = options.record ?? null;
  let generation = 0;
  let exposed = false;
  const events = [];
  const failures = [];
  const control = createWindowController({
    now: () => time,
    verifyToken: async (_, checkRevoked) => {
      assert.equal(checkRevoked, true);
      if (options.revoked) throw Error('revoked');
      return {uid:'test', aud:'raytech-cg-producao',
        iss:'https://securetoken.google.com/raytech-cg-producao',
        auth_time: Math.floor(time/1000) - (options.stale ? 301 : 1)};
    },
    readRole: async (uid, token) => {
      assert.equal(uid,'test');assert.equal(token,'fixture');
      return options.role ?? 'owner';
    },
    singleUse:options.singleUse??false,
    allowRearm:options.allowRearm??false,
    recurringClosure:options.allowRearm?{job:'fixed-job',confirm:async()=>options.schedulerHealthy!==false}:undefined,
    logger:options.logger??(entry=>failures.push(entry)),
    store: {
      read: async () => ({generation, record}),
      replace: async (expected, value) => {
        if (options.failReplace || expected !== generation) return false;
        generation++;
        record = value;
        return true;
      }
    },
    closer: {
      arm: async plan => {
        assert.equal(plan.resource,gateway);
        events.push('armed');
        if (options.failArm) throw Error('scheduler');
      },
      confirm: async () => {events.push('verified'); return !options.failConfirm;},
      close: async plan => {
        assert.equal(plan.id,record.id);
        exposed = false;
        record = {...record,state:'closed'};
        generation++;
      }
    },
    ingress: {
      canOpen: true,
      prepare: async () => 'prepared-etag',
      read: async () => ({public:options.publicIngress??exposed,uid:'fixed',etag:'fixed'}),
      open: async () => {
        events.push('opened');
        exposed = true;
        if (options.ambiguous) throw Error('ambiguous');
      }
    }
  });
  return {
    call: action => control({origin:'https://matos40.github.io',token:'fixture',action}),
    state: () => ({record, exposed}), events, failures,
    expire: () => { time = record.deadline; },
    advance:ms=>{time+=ms;}
  };
}

test('verifies independent close before opening and denies concurrent opens',async()=>{
  const f=fixture();
  const results=await Promise.all([f.call('open'),f.call('open')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(f.events,['armed','verified','opened']);
  assert.equal(new Date(f.state().record.deadline).toISOString(),'2026-12-03T12:10:00.000Z');
});

test('rejects non-owner, revoked session and stale login',async()=>{
  for(const [options,status] of [[{role:'admin'},403],[{revoked:true},401],[{stale:true},401]]){
    const f=fixture(options);
    assert.equal((await f.call('open')).status,status);
    assert.deepEqual(f.events,[]);
  }
});

test('an expired reservation cannot be reopened before verified closure',async()=>{
  const f=fixture();
  await f.call('open');
  f.expire();
  assert.equal((await f.call('status')).state,'expired');
  assert.equal((await f.call('open')).status,409);
});

test('manual close preserves cooldown',async()=>{
  const f=fixture();
  await f.call('open');
  assert.equal((await f.call('close')).state,'protected');
  assert.equal(f.state().exposed,false);
  assert.equal((await f.call('open')).status,409);
});

test('single-use controller never reopens after the first reservation closes',async()=>{
  const f=fixture({singleUse:true});
  assert.equal((await f.call('open')).status,200);
  assert.equal(f.state().record.nextOpen,Number.MAX_SAFE_INTEGER);
  await f.call('close');
  f.expire();
  assert.equal((await f.call('open')).status,409);
  assert.equal(f.events.filter(event=>event==='opened').length,1);
});

test('Owner can CAS-rearm the remaining bounded single-use openings after cooldown',async()=>{
  const f=fixture({singleUse:true,allowRearm:true});
  assert.equal((await f.call('open')).status,200);
  const firstId=f.state().record.id;
  await f.call('close');
  const result=await f.call('rearm');
  assert.equal(result.status,200);
  assert.equal(result.state,'rearmed');
  assert.equal(f.state().record.rearmCount,1);
  assert.notEqual(f.state().record.id,firstId);
  assert.equal(f.state().record.rearmedFrom,firstId);
  assert.equal(f.state().record.rearmedBy,'test');
  assert.equal(f.state().record.nextOpen,Date.UTC(2026,11,3,12,30,21));
  assert.equal((await f.call('open')).status,409);
  f.advance(30*60_000);
  assert.equal((await f.call('open')).status,200);
  assert.equal(f.state().record.rearmCount,1);
  await f.call('close');
  const secondRearm=await f.call('rearm');
  assert.equal(secondRearm.status,200);
  assert.equal(f.state().record.rearmCount,2);
  assert.equal(f.state().record.nextOpen,Date.UTC(2026,11,3,13,0,21));
  assert.equal((await f.call('open')).status,409);
  f.advance(30*60_000);
  assert.equal((await f.call('open')).status,200);
  await f.call('close');
  assert.equal((await f.call('rearm')).status,409);
  f.expire();
  assert.equal((await f.call('open')).status,409);
  assert.equal(f.events.filter(event=>event==='opened').length,3);
});

test('rearm rejects ineligible reservation, unhealthy Scheduler, public gateway, and failed CAS',async()=>{
  const active=fixture({singleUse:true,allowRearm:true,
    record:{id:'active',state:'open',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1}});
  assert.equal((await active.call('rearm')).status,409);
  const spent=fixture({singleUse:true,allowRearm:true,
    record:{id:'spent',state:'closed',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1,rearmCount:2}});
  assert.equal((await spent.call('rearm')).status,409);
  const unhealthy=fixture({singleUse:true,allowRearm:true,schedulerHealthy:false,
    record:{id:'closed',state:'closed',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1}});
  assert.equal((await unhealthy.call('rearm')).status,503);
  const exposed=fixture({singleUse:true,allowRearm:true,publicIngress:true,
    record:{id:'closed',state:'closed',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1}});
  assert.equal((await exposed.call('rearm')).status,503);
  const cas=fixture({singleUse:true,allowRearm:true,failReplace:true,
    record:{id:'closed',state:'closed',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1}});
  assert.equal((await cas.call('rearm')).status,409);
  assert.equal(cas.state().record.nextOpen,Number.MAX_SAFE_INTEGER);
  assert.equal((await fixture().call('rearm')).status,404);
});

test('concurrent rearm requests can spend the persistent allowance only once',async()=>{
  const f=fixture({singleUse:true,allowRearm:true,
    record:{id:'closed',state:'closed',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1,rearmCount:1}});
  const results=await Promise.all([f.call('rearm'),f.call('rearm')]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
  assert.equal(f.state().record.rearmCount,2);
});

test('rearm requires a recent non-revoked Owner session',async()=>{
  const record={id:'closed',state:'closed',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1};
  for(const [options,status] of [[{role:'admin'},403],[{revoked:true},401],[{stale:true},401]]){
    assert.equal((await fixture({singleUse:true,allowRearm:true,record,...options}).call('rearm')).status,status);
  }
});

test('scheduler creation and readback failures keep ingress private',async()=>{
  for(const options of [{failArm:true},{failConfirm:true}]){
    const f=fixture(options);
    assert.equal((await f.call('open')).status,503);
    assert.equal(f.state().exposed,false);
    assert.equal(f.events.includes('opened'),false);
  }
});

test('an ambiguous opening triggers independent close recovery',async()=>{
  const f=fixture({ambiguous:true});
  assert.equal((await f.call('open')).status,503);
  assert.equal(f.state().exposed,false);
});

test('503 diagnostics identify the failed controller stage without leaking data',async()=>{
  const f=fixture({singleUse:true,allowRearm:true,schedulerHealthy:false,record:{id:'closed',state:'closed',resource:gateway,nextOpen:Number.MAX_SAFE_INTEGER,deadline:1}});
  const result=await f.call('rearm');
  assert.equal(result.status,503);
  assert.deepEqual(f.failures,[{event:'monitor_window_failure',action:'rearm',stage:'rearm_scheduler_check',reason:'SCHEDULER_UNHEALTHY'}]);
  assert.doesNotMatch(JSON.stringify(f.failures),/test|token|uid/i);
});

