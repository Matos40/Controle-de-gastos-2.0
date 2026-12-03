import test from 'node:test';
import assert from 'node:assert/strict';
import {createWindowController} from './controller.mjs';
import {createWindowHttpHandler} from './window-http.mjs';
import {createMonitorWindow} from '../../js/productionV2/smartAdminMonitorClient.mjs';

const origin='https://matos40.github.io';
const endpoint='https://controller.example.test/api/monitorWindow';
const now=Date.UTC(2026,11,3,12);

function setup({role='owner',revoked=false,expired=false}={}){
  const events=[];
  let record=null,generation=0;
  const store={
    read:async()=>({record,generation}),
    replace:async(expected,next)=>{
      if(expected!==generation)return false;
      record=next;generation++;return true;
    }
  };
  const control=createWindowController({
    now:()=>now,
    verifyToken:async(token,checkRevoked)=>{
      assert.equal(checkRevoked,true);
      if(revoked||token!=='fixture.jwt')throw Error('session');
      return {uid:'test',aud:'raytech-cg-producao',iss:'https://securetoken.google.com/raytech-cg-producao',
        auth_time:now/1000-(expired?301:1)};
    },
    readRole:async()=>role,store,
    closer:{arm:async()=>events.push('arm'),confirm:async()=>true,close:async()=>{record={...record,state:'closed'};}},
    ingress:{canOpen:true,read:async()=>({uid:'gateway',etag:'initial',public:false}),prepare:async()=>'prepared',
      open:async plan=>{assert.equal(record.openEtag,plan.openEtag);events.push('open');}}
  });
  const handle=createWindowHttpHandler({control});
  let session={uid:'test',getIdToken:async refresh=>{events.push(refresh?'refreshed':'token');return 'fixture.jwt';}};
  const client=createMonitorWindow({endpoint,origin,uid:'test',getSession:()=>session,
    reauthenticate:async()=>events.push('reauthenticate'),
    transport:(url,options)=>{assert.equal(options.credentials,'omit');return handle(new Request(url,{
      ...options,headers:{...options.headers,Origin:origin}
    }));}});
  return {client,handle,events,signOut:()=>{session=null;}};
}

test('Owner opens only after Google reauthentication and closes the reserved window',async()=>{
  const f=setup();
  assert.equal((await f.client('status')).state,'protected');
  assert.equal((await f.client('open')).state,'open');
  assert.deepEqual(f.events,['token','reauthenticate','refreshed','arm','open']);
  assert.equal((await f.client('close')).state,'protected');
  f.signOut();
  assert.equal((await f.client('open')).status,401);
});

test('Admin can see status, and Admin, revoked and stale sessions cannot open',async()=>{
  for(const [opts,status] of [[{role:'admin'},403],[{revoked:true},401],[{expired:true},401]]){
    const f=setup(opts);
    if(opts.role==='admin')assert.equal((await f.client('status')).status,200);
    assert.equal((await f.client('open')).status,status);
    assert.ok(!f.events.includes('arm'));
  }
});

test('default browser configuration sends nothing; unknown origin and extra fields fail closed',async()=>{
  assert.equal(createMonitorWindow({origin,uid:'test'}),undefined);
  const f=setup();
  const request=(caller,body)=>new Request(endpoint,{method:'POST',
    headers:{Origin:caller,Authorization:'Bearer fixture.jwt','Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await f.handle(request('https://bad.example',{action:'open'}))).status,403);
  assert.equal((await f.handle(request(origin,{action:'open',uid:'other'}))).status,400);
  assert.deepEqual(f.events,[]);
});

test('HTTP entry denies a missing bearer before running the controller',async()=>{
  const handle=createWindowHttpHandler({control:()=>assert.fail('controller invoked without a session')});
  const response=await handle(new Request(endpoint,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({action:'open'})}));
  assert.equal(response.status,401);
});

test('concurrent browser opens arm the Scheduler once and a duplicate cannot reopen',async()=>{
  const f=setup();
  const responses=await Promise.all([f.client('open'),f.client('open')]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.events.filter(event=>event==='arm').length,1);
  assert.equal(f.events.filter(event=>event==='open').length,1);
});

test('a delayed Scheduler confirmation cannot open after expiry',async()=>{
  const events=[];
  let clock=now,record=null,generation=0;
  const store={
    read:async()=>({generation,record}),
    replace:async(expected,next)=>{
      if(expected!==generation)return false;
      record=next;generation++;return true;
    }
  };
  const control=createWindowController({
    now:()=>clock,store,
    verifyToken:async()=>({uid:'test',aud:'raytech-cg-producao',iss:'https://securetoken.google.com/raytech-cg-producao',auth_time:now/1000}),
    readRole:async()=> 'owner',
    closer:{arm:async plan=>{clock=plan.deadline;},confirm:async()=>true,
      close:async()=>{events.push('closed');record={...record,state:'closed'};}},
    ingress:{canOpen:true,read:async()=>({uid:'gateway',etag:'initial',public:false}),
      prepare:async()=>assert.fail('prepare after deadline'),open:async()=>assert.fail('open after deadline')}
  });
  const handle=createWindowHttpHandler({control});
  const response=await handle(new Request(endpoint,{method:'POST',
    headers:{Origin:origin,Authorization:'Bearer fixture.jwt','Content-Type':'application/json'},
    body:JSON.stringify({action:'open'})}));
  assert.equal(response.status,503);
  assert.deepEqual(events,['closed']);
});
