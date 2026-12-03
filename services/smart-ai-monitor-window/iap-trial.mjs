import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const button=document.querySelector('#consult');
const status=document.querySelector('#status');
const open=document.querySelector('#open');
try{
  const response=await fetch('/firebase.json',{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const config=await response.json();
  if(config.projectId!=='raytech-cg-producao'||config.authDomain!=='raytech-cg-producao.firebaseapp.com')throw Error();
  const auth=initializeAuth(initializeApp(config),{persistence:inMemoryPersistence,popupRedirectResolver:browserPopupRedirectResolver});
  const setBusy=busy=>{
    button.disabled=busy;
    if(open)open.disabled=busy;
  };
  const consult=async opening=>{
    setBusy(true);
    status.textContent='Aguardando autenticaÃ§Ã£o.';
    let stage='Firebase';
    try{
      const {user}=await signInWithPopup(auth,new GoogleAuthProvider());
      const token=await user.getIdToken();
      stage='consulta';
      const result=await fetch(opening?'/api/window-open':'/api/window-status',{method:'POST',redirect:'error',cache:'no-store',
        credentials:'same-origin',headers:{'X-Raytech-Firebase-Authorization':'Bearer '+token}});
      if(result.headers.get('x-goog-iap-generated-response')){
        status.textContent='SessÃ£o IAP indisponÃ­vel Â· HTTP '+result.status+'.';
        return;
      }
      status.textContent=result.ok&&(await result.json()).state==='protected'
        ?'HTTP 200 Â· Monitor protegido. Abertura desativada.'
        :'Acesso indisponÃ­vel Â· HTTP '+result.status+'.';
    }catch{
      status.textContent=stage==='Firebase'
        ?'NÃ£o foi possÃ­vel concluir o login Firebase.'
        :'NÃ£o foi possÃ­vel consultar o estado. Reabra a pÃ¡gina pelo IAP.';
    }finally{
      await signOut(auth).catch(()=>{});
      setBusy(false);
    }
  };
  setBusy(false);
  button.addEventListener('click',()=>void consult(false));
  open?.addEventListener('click',()=>void consult(true));
}catch{
  status.textContent='ConfiguraÃ§Ã£o indisponÃ­vel.';
}
