import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Readable} from 'node:stream';
import {authProject,officialOrigin,endpoint,metricTarget,createHandler,createProductionReader,readOperator,trialBrowserOrigin} from './admin-read.mjs';
import {createContinuousAdmission} from './continuous-quota.mjs';

const period='2026-11';
const claims={aud:authProject,iss:'https://securetoken.google.com/'+authProject,sub:'actor',uid:'actor',email_verified:true,
  firebase:{sign_in_provider:'google.com'}};
const headers={origin:officialOrigin,'content-type':'application/json',authorization:'Bearer fake.jwt'};
const input={period,uids:['fixture-a']};

async function call(handler,{body=input,hdr=headers,method='POST',url=endpoint}={}) {
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:hdr,method,url});
  const res={writeHead(status,headers){Object.assign(this,{status,headers});},end(value){this.body=value?JSON.parse(value):null;}};
  await handler(req,res);
  return res;
}

test('denies disabled, unrelated routes, origins and unauthenticated requests without querying',async()=>{
  const fail=()=>assert.fail('unexpected call');
  const deps={verifyToken:fail,authorize:fail,readMetrics:fail,admitPost:fail};
  assert.equal((await call(createHandler(deps))).status,404);
  const handler=createHandler({...deps,enabled:true});
  assert.equal((await call(handler,{url:'/api/workspaceReadInvoice'})).status,404);
  assert.equal((await call(handler,{hdr:{...headers,origin:'https://raytech-cg-homologacao.web.app'}})).status,403);
  assert.equal((await call(handler,{hdr:{origin:officialOrigin}})).status,401);
  const response=await call(handler,{method:'OPTIONS',hdr:{origin:officialOrigin,'access-control-request-method':'POST',
    'access-control-request-headers':'authorization, content-type'}});
  assert.equal(response.status,204);
  assert.equal(response.headers['Access-Control-Allow-Origin'],officialOrigin);
  assert.equal((await call(handler,{method:'OPTIONS',hdr:{origin:officialOrigin,'access-control-request-method':'POST',
    'access-control-request-headers':'x-raytech-role'}})).status,403);
});

test('temporary browser origin replaces the default and still requires authentication',async()=>{
  const origin=trialBrowserOrigin('https://monitor-test.example');
  assert.equal(trialBrowserOrigin(),officialOrigin);
  for(const invalid of ['*','http://monitor-test.example',origin+'/','https://user@monitor-test.example'])
    assert.throws(()=>trialBrowserOrigin(invalid));
  const handler=createHandler({enabled:true,browserOrigin:origin,admitPost:()=>assert.fail('unauthenticated request consumed quota'),
    readMetrics:()=>assert.fail('unauthenticated metrics read')});
  const preflight={'access-control-request-method':'POST','access-control-request-headers':'authorization, content-type'};
  const allowed=await call(handler,{method:'OPTIONS',hdr:{...preflight,origin}});
  assert.equal(allowed.status,204);
  assert.equal(allowed.headers['Access-Control-Allow-Origin'],origin);
  assert.equal((await call(handler,{method:'OPTIONS',hdr:{...preflight,origin:officialOrigin}})).status,403);
  assert.equal((await call(handler,{hdr:{origin}})).status,401);
});

test('requires revocation check, production issuer, verified Google session and matching subject',async()=>{
  const fail=()=>assert.fail('metrics or entitlement called');
  for(const candidate of [null,{...claims,aud:'raytech-cg-homologacao',iss:'https://securetoken.google.com/raytech-cg-homologacao'},
    {...claims,sub:'other'},{...claims,email_verified:false},{...claims,firebase:{sign_in_provider:'password'}}]){
    const result=await call(createHandler({enabled:true,admitPost:fail,verifyToken:async (token,revocation)=>{
      assert.equal(token,'fake.jwt');assert.equal(revocation,true);
      if(!candidate)throw Error('revoked');return candidate;
    },authorize:fail,readMetrics:fail}));
    assert.equal(result.status,401);
  }
});

test('authenticates caller on the server and rejects client authority and unbounded selectors',async()=>{
  let reads=0;
  let admissions=0;
  let permitted=false;
  const handler=createHandler({enabled:true,admitPost:async()=>{admissions++;return 'admitted';},verifyToken:async()=>claims,authorize:async (token,uid)=>{
    assert.equal(token,'fake.jwt');assert.equal(uid,'actor');return permitted;
  },readMetrics:async (month,uids)=>{
    reads++;
    assert.deepEqual([month,uids],[period,['fixture-a']]);
    return {state:'absent',scope:'admin'};
  }});
  assert.equal((await call(handler,{hdr:{...headers,'x-raytech-role':'owner'}})).status,403);
  assert.equal(admissions,0);
  permitted=true;
  for(const body of [{...input,role:'owner'},{...input,project:'raytech-cg-homologacao'},
    {...input,uids:['../../default']},{...input,uids:['dupe','dupe']},{...input,uids:Array(21).fill('fixture-a')}]){
    assert.equal((await call(handler,{body})).status,400);
  }
  assert.equal(admissions,0);
  assert.equal((await call(handler)).status,200);
  assert.equal(admissions,1);
  assert.equal(reads,1);
});

test('self scope derives the UID from the verified token and admits a user-only read contract',async()=>{
  let admission=0,reads=0;
  const handler=createHandler({enabled:true,admitPost:async()=>{admission++;return 'admitted';},
    verifyToken:async()=>claims,authorize:async()=>true,
    readMetrics:async(period,uids,options)=>{
      reads++;
      assert.equal(period,'2026-11');
      assert.deepEqual(uids,['actor']);
      assert.deepEqual(options,{userOnly:true});
      return {scope:'self',period,state:'absent',observed:{rows:[{uid:'actor',state:'absent'}]}};
    }});
  const self=await call(handler,{body:{period:'2026-11',scope:'self'}});
  assert.equal(self.status,200);
  assert.deepEqual(self.body,{scope:'self',period:'2026-11',state:'absent',observed:{rows:[{uid:'actor',state:'absent'}]}});
  assert.equal(admission,1);assert.equal(reads,1);
  for(const body of [{period:'2026-11',scope:'self',uids:['victim']},{period:'2026-11',scope:'self',uid:'victim'}])
    assert.equal((await call(handler,{body})).status,400);
  assert.equal(admission,1);assert.equal(reads,1);
});

test('invalid, suspended and out-of-window requests do not reserve a persistent admission',async()=>{
  let used=0,admissionCalls=0,suspended=true;
  const fail=()=>assert.fail('unexpected authorization or metrics call');
  const admission=async()=>{
    admissionCalls++;
    if(suspended)return 'closed';
    used++;
    return 'admitted';
  };
  const handler=createHandler({enabled:true,admitPost:admission,windowOpen:()=>true,
    verifyToken:async()=>claims,authorize:async()=>false,readMetrics:fail});
  assert.equal((await call(handler,{hdr:{...headers,origin:'https://untrusted.example'}})).status,403);
  assert.equal((await call(handler,{method:'OPTIONS',hdr:{origin:officialOrigin,
    'access-control-request-method':'POST','access-control-request-headers':'authorization, content-type'}})).status,204);
  assert.equal((await call(handler,{hdr:{origin:officialOrigin}})).status,401);
  assert.equal(admissionCalls,0);
  assert.equal(used,0);

  const malformed=createHandler({enabled:true,admitPost:admission,verifyToken:async()=>claims,
    authorize:async()=>true,readMetrics:fail});
  assert.equal((await call(malformed,{body:{...input,extra:true}})).status,400);
  assert.equal(admissionCalls,0);
  assert.equal(used,0);

  const expired=createHandler({enabled:true,windowOpen:()=>false,admitPost:async()=>{
    admissionCalls++;return 'admitted';
  },verifyToken:async()=>claims,authorize:async()=>true,readMetrics:fail});
  assert.equal((await call(expired)).status,410);
  assert.equal(admissionCalls,0);

  const closed=createHandler({enabled:true,admitPost:admission,verifyToken:async()=>claims,
    authorize:async()=>true,readMetrics:fail});
  assert.equal((await call(closed)).status,410);
  assert.equal(admissionCalls,1);
  assert.equal(used,0);
});

test('separate handler instances share a one-post persistent ceiling',async()=>{
  let value={period:'2026-12',enabled:true,used:0};
  let generation=1;
  const store={
    read:async()=>({value:{...value},version:String(generation)}),
    replace:async(next,version)=>{
      if(version!==String(generation))return false;
      value={...next};generation++;return true;
    },
  };
  let reads=0;
  const make=()=>createHandler({enabled:true,
    admitPost:createContinuousAdmission({maxPosts:1,store,clock:()=>Date.parse('2026-12-04T12:00:00Z')}),
    verifyToken:async()=>claims,authorize:async()=>true,
    readMetrics:async()=>{reads++;return {state:'absent',scope:'admin'};},
  });
  const results=await Promise.all([call(make()),call(make())]);
  assert.deepEqual(results.map(result=>result.status).sort(),[200,429]);
  assert.equal(value.used,1);
  assert.equal(reads,1);
});

test('role comes only from the active production role document and the unblocked own account',async()=>{
  for(const [role,active,account,blocked,expected] of [
    ['owner',true,'actor',false,true],['admin',true,'actor',false,true],['user',true,'actor',false,false],
    ['admin',false,'actor',false,false],['owner',true,'actor',true,false],['admin',true,'other',false,false]]){
    const seen=[];
    const ok=await readOperator('in-memory','actor',async (url,opts)=>{
      assert.equal(opts.headers.authorization,'Bearer in-memory');
      assert.equal(opts.redirect,'error');
      const u=new URL(url);
      assert.equal(u.origin,'https://firestore.googleapis.com');
      const doc=u.pathname.replace('/v1/','');
      assert.match(doc,/^projects\/raytech-cg-producao\/databases\/\(default\)\/documents\/raytech(?:AdminRoles|Accounts)V334\/actor$/);
      seen.push(doc);
      const roles=doc.includes('AdminRoles');
      assert.deepEqual(u.searchParams.getAll('mask.fieldPaths'),roles?['role','active']:['uid','blocked']);
      return Response.json({name:doc,fields:roles?{role:{stringValue:role},active:{booleanValue:active}}:
        {uid:{stringValue:account},blocked:{booleanValue:blocked}}});
    });
    assert.equal(ok,expected);
    assert.equal(seen.length,2);
  }
});

test('reader uses only the named production database and rejects mixed provenance',async()=>{
  assert.throws(()=>createProductionReader({...metricTarget,databaseId:'ai-monitor-v1'}),/TARGET_MISMATCH/);
  assert.throws(()=>createProductionReader({...metricTarget,projectId:'raytech-cg-homologacao'}),/TARGET_MISMATCH/);
  let mode='mixed';
  const db={...metricTarget,collection:name=>({doc:id=>({path:name+'/'+id})}),
    getAll:async (...refs)=>{
      assert.match(refs[0].path,/^invoiceMonitorProductionTotalsV1\/2026-11$/);
      assert.match(refs[1].path,/^invoiceMonitorProductionUsersV1\/2026-11-[0-9a-f]{64}$/);
      return refs.map((ref,index)=>({ref,exists:mode!=='absent',data:()=>({
        environment:index&&mode==='mixed'?'homologation':'production',period,source:'verified-production-monitor-v1',
        user:index?ref.path.slice(-64):undefined,
        counter:{requests:2,reads:2,completed:1,failed:1,pending:0,tokens:100,tokenReports:1},formats:{pdf:1,image:0},
        privateFixture:'must not return',
      })}));
    }};
  const read=createProductionReader(db);
  const mixed=await read(period,['fixture-a']);
  assert.deepEqual(mixed.observed.rows,[{uid:'fixture-a',state:'unknown'}]);
  assert.equal(mixed.observed.total.tokensReported,100);
  assert.equal(mixed.observed.total.tokenState,'partial');
  mode='production';
  const result=await read(period,['fixture-a']);
  assert.equal(result.observed.rows[0].reads,2);
  assert.equal(result.observed.rows[0].formats.unknown,1);
  assert.ok(!JSON.stringify(result).includes('privateFixture'));
  mode='absent';
  assert.equal((await read(period,['fixture-a'])).state,'absent');
});

test('self-only reader fetches exactly the authenticated user document and no global aggregate',async()=>{
  let readPaths;
  const db={...metricTarget,collection:name=>({doc:id=>({path:name+'/'+id})}),
    getAll:async(...refs)=>{
      readPaths=refs.map(ref=>ref.path);
      return refs.map(ref=>({ref,exists:true,data:()=>({environment:'production',period:'2026-11',
        source:'verified-production-monitor-v1',user:ref.path.slice(-64),
        counter:{requests:1,reads:1,completed:1,failed:0,pending:0,tokens:0,tokenReports:0}})}));
    }};
  const result=await createProductionReader(db)('2026-11',['actor'],{userOnly:true});
  assert.equal(readPaths.length,1);
  assert.match(readPaths[0],/^invoiceMonitorProductionUsersV1\/2026-11-[0-9a-f]{64}$/);
  assert.equal(result.scope,'self');
  assert.equal(result.observed.rows[0].uid,'actor');
  assert.equal(Object.hasOwn(result.observed,'total'),false);
});

test('backend failures are sanitized and concurrency is bounded',async()=>{
  let unblock;
  const ready=new Promise(resolve=>{unblock=resolve;});
  let entered;
  const inRead=new Promise(resolve=>{entered=resolve;});
  let admitted=0;
  const handler=createHandler({enabled:true,admitPost:async()=>{
    if(admitted>=1)return 'exhausted';
    admitted++;return 'admitted';
  },verifyToken:async()=>claims,authorize:async()=>true,
    readMetrics:async()=>{entered();await ready;throw Error('synthetic sensitive detail');}});
  const first=call(handler);
  await inRead;
  assert.equal((await call(handler)).status,429);
  unblock();
  const result=await first;
  assert.equal(result.status,503);
  assert.deepEqual(result.body,{error:'METRICS_UNAVAILABLE'});
  assert.equal(admitted,1);
  assert.equal((await call(handler)).status,429);
  assert.equal(admitted,1);
});

