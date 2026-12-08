import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const button=document.querySelector('#consult');
const status=document.querySelector('#status');
const open=document.querySelector('#open');
const rearm=document.querySelector('#rearm');
const delegation=document.querySelector('#delegation');
try{
  const response=await fetch('/firebase.json',{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const config=await response.json();
  if(config.projectId!=='raytech-cg-producao'||config.authDomain!=='raytech-cg-producao.firebaseapp.com')throw Error();
  const auth=initializeAuth(initializeApp(config),{persistence:inMemoryPersistence,popupRedirectResolver:browserPopupRedirectResolver});
  const setBusy=busy=>{
    button.disabled=busy;
    if(open)open.disabled=busy;
    if(rearm)rearm.disabled=busy;
    if(delegation)delegation.disabled=busy;
  };
  const consult=async operation=>{
    setBusy(true);
    status.textContent='Aguardando autentica\u00e7\u00e3o.';
    let stage='Firebase';
    try{
      const {user}=await signInWithPopup(auth,new GoogleAuthProvider());
      const token=await user.getIdToken();
      stage='consulta';
      const path=operation==='open'?'/api/window-open':operation==='rearm'?'/api/window-rearm':operation==='delegation'?'/api/delegation-check':'/api/window-status';
      const result=await fetch(path,{method:'POST',redirect:'error',cache:'no-store',
        credentials:'same-origin',headers:{'X-Raytech-Firebase-Authorization':'Bearer '+token}});
      if(result.headers.get('x-goog-iap-generated-response')){
        status.textContent='Sess\u00e3o IAP indispon\u00edvel \u00b7 HTTP '+result.status+'.';
        return;
      }
      const resultState=result.ok?await result.json():null;
      if(operation==='delegation'&&resultState?.state==='delegation_verified')
        status.textContent='HTTP 200 · Delegação validada. Nenhuma janela foi aberta.';
      else if(operation==='rearm'&&resultState?.state==='rearmed'&&Number.isSafeInteger(resultState.nextOpen))
        status.textContent='HTTP 200 · Uma abertura rearmada. Disponível após '+new Date(resultState.nextOpen).toLocaleTimeString()+'.';
      else if(operation==='open'&&resultState?.state==='open'&&Number.isSafeInteger(resultState.deadline))
        status.textContent='HTTP 200 \u00b7 Janela aberta at\u00e9 '+new Date(resultState.deadline).toLocaleTimeString()+'.';
      else if(resultState?.state==='scheduler_confirmed')
        status.textContent='HTTP 200 \u00b7 Job de fechamento confirmado. Abertura desativada.';
      else if(resultState?.state==='protected')
        status.textContent='HTTP 200 \u00b7 Monitor protegido.';
      else status.textContent='Acesso indispon\u00edvel \u00b7 HTTP '+result.status+'.';
    }catch{
      status.textContent=stage==='Firebase'
        ?'N\u00e3o foi poss\u00edvel concluir o login Firebase.'
        :'N\u00e3o foi poss\u00edvel consultar o estado. Reabra a p\u00e1gina pelo IAP.';
    }finally{
      await signOut(auth).catch(()=>{});
      setBusy(false);
    }
  };
  setBusy(false);
  button.addEventListener('click',()=>void consult('status'));
  open?.addEventListener('click',()=>void consult('open'));
  rearm?.addEventListener('click',()=>void consult('rearm'));
  delegation?.addEventListener('click',()=>void consult('delegation'));
}catch{
  status.textContent='Configura\u00e7\u00e3o indispon\u00edvel.';
}
