import assert from 'node:assert/strict';
import test from 'node:test';
import {createWindowStore} from './window-store.mjs';

function response(status, value) {
  return {status, ok:status>=200&&status<300, json:async()=>value};
}

test('window store preserves one-time rearm audit fields with generation CAS',async()=>{
  let generation='7';
  let record={id:'old-window',state:'closed',resource:'projects/raytech-3d/locations/us-central1/services/raytech-monitor-production-gateway',deadline:1,nextOpen:Number.MAX_SAFE_INTEGER};
  const request=async(url,options={})=>{
    const parsed=new URL(url);
    if(parsed.hostname==='storage.googleapis.com'&&parsed.pathname.startsWith('/storage/v1/')){
      if(parsed.searchParams.get('alt')==='media')return response(200,record);
      return response(200,{generation});
    }
    if(parsed.hostname==='storage.googleapis.com'&&parsed.pathname==='/upload/storage/v1/b/raytech-3d-monitor-prod-read-quota/o'){
      assert.equal(options.method,'POST');
      const expected=parsed.searchParams.get('ifGenerationMatch');
      if(expected!==generation)return response(412,{});
      record=JSON.parse(options.body);generation=String(Number(generation)+1);
      return response(200,{});
    }
    throw Error('unexpected request');
  };
  const store=createWindowStore(request);
  const previous=await store.read();
  assert.equal(previous.record.rearmCount,undefined); // legacy records remain readable
  const next={...previous.record,id:'new-window',rearmedFrom:previous.record.id,rearmCount:1,rearmedAt:100,rearmedBy:'owner-uid',nextOpen:200};
  assert.equal(await store.replace(previous.generation,next),true);
  assert.deepEqual(record,next);
  assert.equal((await store.read()).record.rearmCount,1);
  assert.equal(await store.replace(previous.generation,{...next,id:'stale'}),false);
});

test('window store rejects malformed or unlimited rearm counts',async()=>{
  for(const rearmCount of [-1,2,1.5]){
    const request=async url=>new URL(url).searchParams.get('alt')==='media'
      ?response(200,{id:'bad',state:'closed',deadline:1,nextOpen:1,rearmCount})
      :response(200,{generation:'1'});
    await assert.rejects(createWindowStore(request).read(),/WINDOW_RECORD/);
  }
});
