import {createHash} from 'node:crypto';

export const authProject = 'raytech-cg-producao';
export const officialOrigin = 'https://matos40.github.io';
export const endpoint = '/api/workspaceInvoiceMonitorAdmin';
export const uidPattern = /^[-\w]{1,128}$/;
export const metricTarget = Object.freeze({projectId:'raytech-3d', databaseId:'ai-monitor-production-v1'});
const maxBytes = 4096;

export async function readOperator(token, uid, transport=fetch) {
  const get = async (collection, fields) => {
    const root = 'https://firestore.googleapis.com/v1/projects/'+authProject+'/databases/(default)/documents/';
    const mask = new URLSearchParams(fields.map(field=>['mask.fieldPaths',field]));
    const response = await transport(root+collection+'/'+encodeURIComponent(uid)+'?'+mask,{
      headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(2000),
    });
    if ([404,403].includes(response.status)) return null;
    if (!response.ok) throw Error('OPERATOR_LOOKUP_UNAVAILABLE');
    const doc = await response.json();
    if(doc.name !== 'projects/'+authProject+'/databases/(default)/documents/'+collection+'/'+uid)
      throw Error('OPERATOR_LOOKUP_MISMATCH');
    return doc.fields;
  };

  const [role,account] = await Promise.all([
    get('raytechAdminRolesV334',['role','active']),
    get('raytechAccountsV334',['uid','blocked']),
  ]);
  return role?.active?.booleanValue===true && ['owner','admin'].includes(role?.role?.stringValue)
    && account?.uid?.stringValue===uid && account?.blocked?.booleanValue===false;
}

const counts = ['requests','reads','completed','failed','pending','tokens','tokenReports'];
const nonnegative = value => Number.isSafeInteger(value)&&value>=0;

function observed(data, period, user) {
  if(data?.environment!=='production'||data.source!=='verified-production-monitor-v1'||
    data.period!==period||data.user!==user)return null;
  const c=data.counter;
  if(!c||!counts.every(key=>nonnegative(c[key]))||c.reads>c.requests||
    c.reads!==c.completed+c.failed+c.pending||c.tokenReports>c.completed+c.failed||
    (!c.tokenReports&&c.tokens))return null;
  const formats=data.formats;
  if(formats!==undefined&&(!nonnegative(formats?.pdf)||!nonnegative(formats?.image)||
    formats.pdf+formats.image>c.reads))return null;
  return {
    requests:c.requests,reads:c.reads,completed:c.completed,failed:c.failed,pending:c.pending,
    tokensReported:c.tokenReports?c.tokens:null,
    tokenState:!c.tokenReports?'unknown':c.tokenReports===c.completed+c.failed?'known':'partial',
    ...(formats?{formats:{pdf:formats.pdf,image:formats.image,unknown:c.reads-formats.pdf-formats.image}}:{}),
  };
}

export function createProductionReader(db) {
  if(db.projectId!==metricTarget.projectId||db.databaseId!==metricTarget.databaseId)
    throw Error('PRODUCTION_METRICS_TARGET_MISMATCH');
  return async (period,uids,{userOnly=false}={}) => {
    if(userOnly&&uids.length!==1)throw Error('SELF_QUERY_UID_MISMATCH');
    const refs=userOnly?[]:[db.collection('invoiceMonitorProductionTotalsV1').doc(period)];
    const keys=uids.map(uid=>createHash('sha256').update('invoice-monitor-production-v1:'+uid).digest('hex'));
    for(const key of keys)refs.push(db.collection('invoiceMonitorProductionUsersV1').doc(period+'-'+key));
    const snapshots=await db.getAll(...refs);
    if(snapshots.length!==refs.length||snapshots.some((snap,i)=>snap.ref.path!==refs[i].path))
      throw Error('PRODUCTION_METRICS_READ_MISMATCH');
    const [total,...users]=userOnly?[null,...snapshots]:snapshots;
    const rows=users.map((snap,i)=>({uid:uids[i],state:snap.exists?'unknown':'absent',
      ...(snap.exists?observed(snap.data(),period,keys[i]):null)}));
    if(userOnly)return {scope:'self',period,state:users.some(s=>s.exists)?'unknown':'absent',observed:{rows}};
    const summary=total.exists?observed(total.data(),period,undefined):null;
    return {scope:'admin',period,state:total.exists||users.some(s=>s.exists)?'unknown':'absent',
      observed:{rows,...(summary?{total:summary}:{})}};
  };
}

export function trialBrowserOrigin(value=officialOrigin) {
  const url=new URL(value);
  if(url.protocol!=='https:'||url.origin!==value||url.port||!url.hostname.includes('.'))
    throw Error('INVALID_TRIAL_BROWSER_ORIGIN');
  return value;
}

export function createHandler({verifyToken,authorize=readOperator,readMetrics,admitPost,windowOpen=()=>true,enabled=false,browserOrigin=officialOrigin}) {
  let active=0;
  return async function handle(req,res) {
    const origin=req.headers.origin;
    const send=(status,body,extra={})=>{
      res.writeHead(status,{
        'Cache-Control':'no-store','Vary':'Origin',
        'Content-Type':'application/json; charset=utf-8',
        ...(origin===browserOrigin?{'Access-Control-Allow-Origin':browserOrigin}:{}),...extra,
      });
      res.end(body===undefined?undefined:JSON.stringify(body));
    };
    if(req.url!==endpoint||!enabled)return send(404,{error:'NOT_FOUND'});
    if(origin!==browserOrigin)return send(403,{error:'ACCESS_DENIED'});
    if(req.method==='OPTIONS'){
      const headers=(req.headers['access-control-request-headers']??'').split(',').map(h=>h.trim().toLowerCase());
      if(req.headers['access-control-request-method']!=='POST'||headers.some(h=>!['authorization','content-type'].includes(h)))
        return send(403,{error:'ACCESS_DENIED'});
      return send(204,undefined,{'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Authorization, Content-Type'});
    }
    if(req.method!=='POST')return send(405,{error:'METHOD_NOT_ALLOWED'},{Allow:'POST, OPTIONS'});
    const bearer=/^Bearer ([-\w.]{1,8192})$/.exec(req.headers.authorization??'');
    if(!bearer)return send(401,{error:'INVALID_SESSION'});
    if(!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type']??''))return send(415,{error:'INVALID_CONTENT_TYPE'});
    if(active)return send(429,{error:'QUERY_BUSY'});
    active++;
    try{
      let claims;
      try {claims=await verifyToken(bearer[1],true);}
      catch {return send(401,{error:'INVALID_SESSION'});}
      if(claims?.aud!==authProject||claims?.iss!=='https://securetoken.google.com/'+authProject||
        !uidPattern.test(claims?.uid??'')||claims.sub!==claims.uid||
        claims.firebase?.sign_in_provider!=='google.com'||claims.email_verified!==true)
        return send(401,{error:'INVALID_SESSION'});
      if(!await authorize(bearer[1],claims.uid))return send(403,{error:'ACCESS_DENIED'});
      let input;
      try{
        const chunks=[];
        let size=0;
        for await(const chunk of req){
          size+=chunk.length;
          if(size>maxBytes)return send(413,{error:'QUERY_TOO_LARGE'});
          chunks.push(chunk);
        }
        input=JSON.parse(Buffer.concat(chunks));
      }catch{return send(400,{error:'INVALID_QUERY'});}
      const selfOnly=!!input&&Object.keys(input).length===2&&
        Object.hasOwn(input,'period')&&input.scope==='self';
      const adminQuery=!!input&&Object.keys(input).length===2&&
        Object.hasOwn(input,'period')&&Object.hasOwn(input,'uids');
      if(!input||typeof input.period!=='string'||!/^20\d\d-(0[1-9]|1[0-2])$/.test(input.period)||
        input.period>new Date().toISOString().slice(0,7)||(!selfOnly&&!adminQuery)||
        (adminQuery&&(!Array.isArray(input.uids)||input.uids.length>20||new Set(input.uids).size!==input.uids.length||
          !input.uids.every(uid=>typeof uid==='string'&&uidPattern.test(uid)))))return send(400,{error:'INVALID_QUERY'});
      const uids=selfOnly?[claims.uid]:input.uids;
      // Reserve only after the caller, query, window, and persistent suspension are valid.
      if(!windowOpen())return send(410,{error:'TRIAL_CLOSED'});
      let admission;
      try{admission=await admitPost?.();}catch{}
      if(admission==='closed')return send(410,{error:'TRIAL_CLOSED'});
      if(admission==='exhausted')return send(429,{error:'TRIAL_QUOTA_EXHAUSTED'});
      if(admission!=='admitted')return send(503,{error:'TRIAL_QUOTA_UNAVAILABLE'});
      return send(200,await readMetrics(input.period,uids,{userOnly:selfOnly}));
    }catch{
      return send(503,{error:'METRICS_UNAVAILABLE'});
    }finally{active--;}
  };
}

