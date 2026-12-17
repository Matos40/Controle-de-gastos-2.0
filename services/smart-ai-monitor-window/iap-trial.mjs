import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const button=document.querySelector('#consult');
const status=document.querySelector('#status');
const open=document.querySelector('#open');
const rearm=document.querySelector('#rearm');
const delegation=document.querySelector('#delegation');
const history=document.querySelector('#history');
const period=document.querySelector('#period');
let windowOpen=false;
let historyAttempted=false;
const formatCount=value=>Number.isSafeInteger(value)&&value>=0?new Intl.NumberFormat('pt-BR').format(value):'Desconhecido';
const showHistory=(result,code)=>{
  if(code===200&&result?.state==='absent'){
    status.textContent='HTTP 200 · Sem registros do seu usuário neste período.';return;
  }
  if(code===200&&['present','incomplete'].includes(result?.state)){
    const m=result.observed||{};
    const coverage=result.state==='incomplete'||m.tokenState!=='known'||!Number.isSafeInteger(m.tokensReported)
      ?'Cobertura incompleta · ':'';
    status.textContent='HTTP 200 · '+coverage+'Somente consumo registrado · '+result.period+
      ' · '+formatCount(m.requests)+' requisições · '+formatCount(m.reads)+' leituras · '+
      formatCount(m.completed)+' concluídas · '+formatCount(m.failed)+' falhas · '+
      (Number.isSafeInteger(m.tokensReported)?formatCount(m.tokensReported)+' tokens informados':'tokens desconhecidos');
    return;
  }
  const messages={401:'Sessão inválida ou expirada.',403:'Acesso negado.',410:'Consulta suspensa ou janela encerrada.',
    429:'Cota indisponível ou consulta ocupada.',500:'Resultado inconclusivo. Não tente novamente: a persistência pode ser desconhecida.',
    502:'Resultado inconclusivo. Não tente novamente: a persistência pode ser desconhecida.',
    503:'Resultado inconclusivo. Não tente novamente: a persistência pode ser desconhecida.',
    504:'Resultado inconclusivo. Não tente novamente: a persistência pode ser desconhecida.'};
  status.textContent='HTTP '+code+' · '+(messages[code]||'Consulta indisponível; cobertura incompleta.');
};
try{
  const response=await fetch('/firebase.json',{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const config=await response.json();
  if(config.projectId!=='raytech-cg-producao'||config.authDomain!=='raytech-cg-producao.firebaseapp.com')throw Error();
  const auth=initializeAuth(initializeApp(config),{persistence:inMemoryPersistence,popupRedirectResolver:browserPopupRedirectResolver});
  if(period)period.value=new Date().toISOString().slice(0,7);
  const setBusy=busy=>{
    button.disabled=busy;
    if(open)open.disabled=busy;
    if(rearm)rearm.disabled=busy;
    if(delegation)delegation.disabled=busy;
    if(history)history.disabled=busy||!windowOpen||historyAttempted;
    if(period)period.disabled=busy;
  };
  const consult=async operation=>{
    if(operation==='history'&&!windowOpen){
      status.textContent='Confirme primeiro que a janela está aberta.';return;
    }
    if(operation==='history'&&historyAttempted){
      status.textContent='Esta tentativa já foi usada. Não repita a consulta.';return;
    }
    if(operation==='history'&&(!period?.value||!/^20\d\d-(0[1-9]|1[0-2])$/.test(period.value))){
      status.textContent='Selecione um mês válido.';return;
    }
    setBusy(true);
    status.textContent='Aguardando autentica\u00e7\u00e3o.';
    let stage='Firebase';
    try{
      const {user}=await signInWithPopup(auth,new GoogleAuthProvider());
      const token=await user.getIdToken();
      stage='consulta';
      const path=operation==='open'?'/api/window-open':operation==='rearm'?'/api/window-rearm':operation==='delegation'?'/api/delegation-check':
        operation==='history'?'/api/history-query':'/api/window-status';
      const headers={'X-Raytech-Firebase-Authorization':'Bearer '+token};
      if(operation==='history')headers['Content-Type']='application/json';
      if(operation==='history')historyAttempted=true;
      const result=await fetch(path,{method:'POST',redirect:'error',cache:'no-store',credentials:'same-origin',headers,
        ...(operation==='history'?{body:JSON.stringify({period:period.value})}:{})});
      if(result.headers.get('x-goog-iap-generated-response')){
        status.textContent='Sess\u00e3o IAP indispon\u00edvel \u00b7 HTTP '+result.status+'.';
        return;
      }
      const resultState=await result.json().catch(()=>null);
      if(operation==='history'){
        showHistory(resultState,result.status);return;
      }
      if(operation==='status')windowOpen=result.ok&&resultState?.state==='window_open';
      if(operation==='delegation'&&resultState?.state==='delegation_verified')
        status.textContent='HTTP 200 · Delegação validada. Nenhuma janela foi aberta.';
      else if(operation==='rearm'&&resultState?.state==='rearmed'&&Number.isSafeInteger(resultState.nextOpen))
        status.textContent='HTTP 200 · Uma abertura rearmada. Disponível após '+new Date(resultState.nextOpen).toLocaleTimeString()+'.';
      else if(operation==='open'&&resultState?.state==='open'&&Number.isSafeInteger(resultState.deadline)){
        windowOpen=true;
        status.textContent='HTTP 200 \u00b7 Janela aberta at\u00e9 '+new Date(resultState.deadline).toLocaleTimeString()+'.';
      }
      else if(resultState?.state==='window_open')
        status.textContent='HTTP 200 · Janela aberta. Consulta disponível.';
      else if(resultState?.state==='scheduler_confirmed')
        status.textContent='HTTP 200 \u00b7 Job de fechamento confirmado. Abertura desativada.';
      else if(resultState?.state==='protected'){
        windowOpen=false;
        status.textContent='HTTP 200 \u00b7 Monitor protegido.';
      }else{
        if(operation==='status')windowOpen=false;
        status.textContent='Acesso indispon\u00edvel \u00b7 HTTP '+result.status+'.';
      }
    }catch{
      status.textContent=stage==='Firebase'
        ?'N\u00e3o foi poss\u00edvel concluir o login Firebase.'
        :'N\u00e3o foi poss\u00edvel consultar o estado. Reabra a p\u00e1gina pelo IAP.';
    }finally{
      await signOut(auth).catch(()=>{});
      setBusy(false);
    }
  };
  if(history)history.disabled=true;
  if(period)period.disabled=true;
  setBusy(false);
  button.addEventListener('click',()=>void consult('status'));
  open?.addEventListener('click',()=>void consult('open'));
  rearm?.addEventListener('click',()=>void consult('rearm'));
  delegation?.addEventListener('click',()=>void consult('delegation'));
  history?.addEventListener('click',()=>void consult('history'));
}catch{
  status.textContent='Configura\u00e7\u00e3o indispon\u00edvel.';
}

