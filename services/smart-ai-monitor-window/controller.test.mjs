import assert from 'node:assert/strict';
import test from 'node:test';
import {createWindowController, gateway} from './controller.mjs';

function fixture(options = {}) {
  let time = Date.UTC(2026, 11, 3, 12, 0, 21);
  let record = null;
  let generation = 0;
  let exposed = false;
  const events = [];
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
    store: {
      read: async () => ({generation, record}),
      replace: async (expected, value) => {
        if (expected !== generation) return false;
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
      read: async () => ({public:exposed,uid:'fixed',etag:'fixed'}),
      open: async () => {
        events.push('opened');
        exposed = true;
        if (options.ambiguous) throw Error('ambiguous');
      }
    }
  });
  return {
    call: action => control({origin:'https://matos40.github.io',token:'fixture',action}),
    state: () => ({record, exposed}), events,
    expire: () => { time = record.deadline; }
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

