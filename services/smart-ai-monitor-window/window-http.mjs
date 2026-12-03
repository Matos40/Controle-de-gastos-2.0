const origin='https://matos40.github.io';
const path='/api/monitorWindow';

export function createWindowHttpHandler({control}) {
  return async request=>{
    const requestOrigin=request.headers.get('origin');
    if(new URL(request.url).pathname!==path)return new Response(null,{status:404});
    if(requestOrigin!==origin)return new Response(null,{status:403});
    const headers={'Access-Control-Allow-Origin':origin,Vary:'Origin','Cache-Control':'no-store'};
    if(request.method==='OPTIONS'){
      const method=request.headers.get('access-control-request-method');
      const requested=(request.headers.get('access-control-request-headers')||'').toLowerCase().split(',').map(s=>s.trim());
      if(method!=='POST'||requested.some(name=>!['authorization','content-type'].includes(name)))return new Response(null,{status:403});
      return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':'POST',
        'Access-Control-Allow-Headers':'Authorization, Content-Type'}});
    }
    if(request.method!=='POST')return new Response(null,{status:405,headers});
    const match=/^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(request.headers.get('authorization')||'');
    if(!match)return new Response(null,{status:401,headers});
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||'')){
      return new Response(null,{status:415,headers});
    }
    let payload;
    try {
      const reader=request.body?.getReader();
      if(!reader)return new Response(null,{status:400,headers});
      const decoder=new TextDecoder('utf-8',{fatal:true});
      let source='',size=0;
      for(;;){
        const {value,done}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>256){await reader.cancel();return new Response(null,{status:413,headers});}
        source+=decoder.decode(value,{stream:true});
      }
      payload=JSON.parse(source+decoder.decode());
    } catch {
      return new Response(null,{status:400,headers});
    }
    if(!payload||Object.keys(payload).length!==1||!['status','open','close'].includes(payload.action)){
      return new Response(null,{status:400,headers});
    }
    try{
      const {status,state,deadline}=await control({origin:requestOrigin,token:match[1],action:payload.action});
      return Response.json({state,deadline},{status,headers});
    }catch{
      return new Response(null,{status:503,headers});
    }
  };
}
