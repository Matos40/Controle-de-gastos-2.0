import {authProject,endpoint,officialOrigin,readOperator,uidPattern} from './admin-read.mjs';

export const privateMonitorOrigin='https://raytech-monitor-production-admin-w53q6gh2xq-uc.a.run.app';
export const gatewayService='raytech-monitor-production-gateway';
export const gatewayIdentity='raytech-monitor-prod-gateway@raytech-3d.iam.gserviceaccount.com';
const metadata='http://metadata.google.internal/computeMetadata/v1';

async function readMetadata(path,signal,transport) {
  const response=await transport(metadata+'/'+path,{headers:{'Metadata-Flavor':'Google'},redirect:'error',signal});
  if(!response.ok||response.headers.get('Metadata-Flavor')!=='Google')throw Error('METADATA_UNAVAILABLE');
  return (await response.text()).trim();
}

export async function verifyGatewayRuntime(service,transport=fetch) {
  if(service!==gatewayService)throw Error('INVALID_GATEWAY_SERVICE');
  const signal=AbortSignal.timeout(2000);
  const [project,identity]=await Promise.all([
    readMetadata('project/project-id',signal,transport),
    readMetadata('instance/service-accounts/default/email',signal,transport),
  ]);
  if(project!=='raytech-3d'||identity!==gatewayIdentity)throw Error('INVALID_GATEWAY_IDENTITY');
}

export function createPrivateMonitorClient(transport=fetch) {
  return async (firebaseToken,input,signal)=>{
    const identityToken=await readMetadata('instance/service-accounts/default/identity?'+
      new URLSearchParams({audience:privateMonitorOrigin,format:'full'}),signal,transport);
    if(!/^[-\w]+\.[-\w]+\.[-\w]+$/.test(identityToken))throw Error('INVALID_GATEWAY_ID_TOKEN');
    return transport(privateMonitorOrigin+endpoint,{method:'POST',redirect:'error',signal,headers:{
      Origin:officialOrigin,'Content-Type':'application/json',Authorization:'Bearer '+firebaseToken,
      'X-Serverless-Authorization':'Bearer '+identityToken,
    },body:JSON.stringify(input)});
  };
}

export function createGatewayHandler({enabled=false,verifyToken,authorize=readOperator,forward=createPrivateMonitorClient()}) {
  return async (req,res)=>{
    const origin=req.headers.origin;
    const send=(status,body,extra={})=>{
      res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8',Vary:'Origin',
        ...(origin===officialOrigin?{'Access-Control-Allow-Origin':officialOrigin}:{}),...extra});
      res.end(body===undefined?undefined:JSON.stringify(body));
    };
    if(!enabled||req.url!==endpoint)return send(404,{error:'NOT_FOUND'});
    if(origin!==officialOrigin)return send(403,{error:'ACCESS_DENIED'});
    if(req.method==='OPTIONS'){
      const headers=(req.headers['access-control-request-headers']??'').split(',').map(name=>name.trim().toLowerCase());
      if(req.headers['access-control-request-method']!=='POST'||headers.some(name=>!['authorization','content-type'].includes(name)))
        return send(403,{error:'ACCESS_DENIED'});
      return send(204,undefined,{'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Authorization, Content-Type'});
    }
    if(req.method!=='POST')return send(405,{error:'METHOD_NOT_ALLOWED'},{Allow:'POST, OPTIONS'});
    const bearer=/^Bearer ([-\w.]{1,8192})$/.exec(req.headers.authorization??'');
    if(!bearer)return send(401,{error:'INVALID_SESSION'});
    if(!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type']??''))return send(415,{error:'INVALID_CONTENT_TYPE'});
    const signal=AbortSignal.timeout(9500);
    const token=bearer[1];
    let claims;
    try{claims=await verifyToken(token,true);}
    catch{return send(401,{error:'INVALID_SESSION'});}
    if(claims?.aud!==authProject||claims?.iss!=='https://securetoken.google.com/'+authProject||
      !uidPattern.test(claims?.uid??'')||claims.sub!==claims.uid||
      claims.firebase?.sign_in_provider!=='google.com'||claims.email_verified!==true)
      return send(401,{error:'INVALID_SESSION'});
    try {
      if(!await authorize(token,claims.uid))return send(403,{error:'ACCESS_DENIED'});
      let input;
      try{
        const chunks=[];
        let size=0;
        for await(const chunk of req){
          size+=chunk.length;
          if(size>4096)return send(413,{error:'QUERY_TOO_LARGE'});
          chunks.push(chunk);
        }
        input=JSON.parse(Buffer.concat(chunks));
      }catch{return send(400,{error:'INVALID_QUERY'});}
      if(!input||Object.keys(input).length!==2||typeof input.period!=='string'||
        !/^20\d\d-(0[1-9]|1[0-2])$/.test(input.period)||input.period>new Date().toISOString().slice(0,7)||
        !Array.isArray(input.uids)||input.uids.length>20||new Set(input.uids).size!==input.uids.length||
        !input.uids.every(uid=>typeof uid==='string'&&uidPattern.test(uid)))
        return send(400,{error:'INVALID_QUERY'});
      signal.throwIfAborted();
      const response=await forward(token,input,signal);
      const errors={401:'INVALID_SESSION',403:'ACCESS_DENIED',410:'TRIAL_CLOSED',429:'MONITOR_UNAVAILABLE',503:'METRICS_UNAVAILABLE'};
      if(response.status!==200){
        await response.body?.cancel();
        if(Object.hasOwn(errors,response.status))return send(response.status,{error:errors[response.status]});
        return send(502,{error:'MONITOR_UNAVAILABLE'});
      }
      const data=await response.json();
      if(data?.scope!=='admin'||data.period!==input.period||
        !['absent','unknown'].includes(data.state)||!Array.isArray(data.observed?.rows)||
        data.observed.rows.some(row=>!input.uids.includes(row?.uid)))
        return send(502,{error:'MONITOR_UNAVAILABLE'});
      return send(200,data);
    }catch{return send(503,{error:'MONITOR_UNAVAILABLE'});}
  };
}
