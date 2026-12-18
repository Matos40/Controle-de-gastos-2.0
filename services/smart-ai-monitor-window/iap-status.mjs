const project = 'raytech-cg-producao';
const security = {
  'Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; script-src 'self' https://www.gstatic.com https://apis.google.com; connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://raytech-cg-producao.firebaseapp.com; frame-src https://raytech-cg-producao.firebaseapp.com; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
};

function safeReason(error){const code=error?.code;if(Number.isInteger(code)&&code>=400&&code<=599)return `HTTP_${code}`;const message=typeof error?.message==='string'?error.message:'';return /^[A-Z][A-Z0-9_]{0,63}$/.test(message)?message:'INTERNAL';}
export function createIapStatusHandler({origin,ownerEmail,verifyIap,verifyFirebase,readRole,readState,openWindow,rearmWindow,verifyDelegation,historyQuery,clientScript,firebase,now=Date.now,logger=entry=>console.warn(JSON.stringify(entry))}) {
  const json=(value,status)=>Response.json(value,{status,headers:security});
  const logFailure=(operation,stage,reason)=>{try{logger({event:'iap_controller_failure',operation,stage,reason});}catch{}};
  return async request=>{
    const url = new URL(request.url);
    if(url.origin!==origin||url.search||url.hash)return json({},403);
    if(request.method==='OPTIONS')return json({},405);
    const assertion=request.headers.get('x-goog-iap-jwt-assertion');
    if(!assertion)return json({},401);
    let iap;
    try{iap=await verifyIap(assertion);}catch{return json({},401);}
    if(iap?.email!==ownerEmail)return json({},403);
    if(request.method==='GET'&&url.pathname==='/')return new Response(
      '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Smart AI Monitor</title><h1>Smart AI Monitor</h1><p>'+(openWindow?'Ensaio de uma única janela. Fechamento automático armado por até dez minutos.':'Ensaio de acesso. A abertura de janelas est\u00e1 desativada.')+'</p><button id="consult" disabled>Entrar com Google e verificar estado</button>'+(verifyDelegation?'<button id="delegation" disabled>Validar delega\u00e7\u00e3o sem abrir janela</button>':'')+(rearmWindow?'<button id="rearm" disabled>Rearmar uma abertura única</button>':'')+(openWindow?'<button id="open" disabled>Abrir janela de ensaio</button>':'')+(historyQuery?'<section><label for="period">Mês UTC</label> <input id="period" type="month" required><button id="history" disabled>Consultar meu histórico uma vez</button><p>Uma tentativa por clique. Se o resultado ficar inconclusivo, não repita: a persistência pode ser desconhecida.</p></section>':'')+'<p id="status" role="status" aria-live="polite"></p><script type="module" src="/trial.mjs"></script></html>',
      {headers:{...security,'Content-Type':'text/html; charset=utf-8'}});
    if(request.method==='GET'&&url.pathname==='/trial.mjs')return new Response(clientScript,
      {headers:{...security,'Content-Type':'text/javascript; charset=utf-8'}});
    if(request.method==='GET'&&url.pathname==='/firebase.json')return json(firebase,200);
    const opening=url.pathname==='/api/window-open';
    const rearming=url.pathname==='/api/window-rearm';
    const delegation=url.pathname==='/api/delegation-check';
    const querying=url.pathname==='/api/history-query';
    const operation=opening?'window_open':rearming?'window_rearm':querying?'history_query':'window_status';
    let stage='owner_profile';
    if(request.method!=='POST'||(url.pathname!=='/api/window-status'&&(!opening||!openWindow)&&(!rearming||!rearmWindow)&&(!delegation||!verifyDelegation)&&(!querying||!historyQuery)))return json({},404);
    if(request.headers.get('origin')!==origin)return json({},403);
    const token=/^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(request.headers.get('x-raytech-firebase-authorization')||'')?.[1];
    if(!token)return json({},401);
    let session;
    try{session=await verifyFirebase(token,true);}catch{return json({},401);}
    if(session?.aud!==project||session.iss!=='https://securetoken.google.com/'+project||
      !/^[-\w]{1,128}$/.test(session.uid??'')||session.sub!==session.uid||
      session.firebase?.sign_in_provider!=='google.com'||!session.email_verified||
      session.email!==iap.email||!Number.isSafeInteger(session.auth_time)||
      session.auth_time*1000>now()||now()-session.auth_time*1000>300_000)return json({},401);
    try{
      if(await readRole(token,session.uid)!=='owner')return json({},403);
      if(delegation){
        await verifyDelegation({session});
        return json({state:'delegation_verified'},200);
      }
      if(opening||rearming){
        if(rearming&&request.body!==null)return json({},413);
        if(!Number.isSafeInteger(session.auth_time)||session.auth_time*1000>now()||now()-session.auth_time*1000>300_000)return json({},401);
      }
      if(opening){
        stage='window_open_controller';
        const result=await openWindow({session,token});
        if(result.status>=500)logFailure(operation,stage,`UPSTREAM_HTTP_${result.status}`);
        return json(result.status===200?{state:'open',deadline:result.deadline}:{},result.status);
      }
      if(rearming){
        stage='window_rearm_controller';
        const result=await rearmWindow({session,token});
        if(result.status>=500)logFailure(operation,stage,`UPSTREAM_HTTP_${result.status}`);
        return json(result.status===200?{state:'rearmed',nextOpen:result.nextOpen}:{},result.status);
      }
      if(querying){
        if(request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')return json({},415);
        let input;
        try{const body=await request.text();if(body.length>256)return json({},413);input=JSON.parse(body);}catch{return json({},400);}
        if(!input||Array.isArray(input)||Object.keys(input).length!==1||
          typeof input.period!=='string'||!/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(input.period)||
          input.period>new Date(now()).toISOString().slice(0,7))return json({},400);
        stage='history_backend';
        const result=await historyQuery({session,token,period:input.period});
        if(!result||!Number.isInteger(result.status)||result.status<100||result.status>599){logFailure(operation,stage,'INVALID_BACKEND_RESPONSE');return json({},503);}
        if(result.status>=500)logFailure(operation,stage,`UPSTREAM_HTTP_${result.status}`);
        return json(result.body??{},result.status);
      }
      stage='window_status_read';
      const state=await readState();
      if(['protected','scheduler_confirmed','window_open'].includes(state))return json({state},200);
      logFailure(operation,stage,'STATE_UNAVAILABLE');
      return json({},503);
    }catch(error){logFailure(operation,stage,safeReason(error));return json({},503);}
  };
}


