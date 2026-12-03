import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const button=document.querySelector('#consult');
const status=document.querySelector('#status');
try{
  const response=await fetch('/firebase.json',{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const config=await response.json();
  if(config.projectId!=='raytech-cg-producao'||config.authDomain!=='raytech-cg-producao.firebaseapp.com')throw Error();
  const auth=initializeAuth(initializeApp(config),{persistence:inMemoryPersistence,popupRedirectResolver:browserPopupRedirectResolver});
  button.disabled=false;
  button.addEventListener('click',async()=>{
    button.disabled=true;
    status.textContent='Aguardando autenticação.';
    let stage='Firebase';
    try{
      const {user}=await signInWithPopup(auth,new GoogleAuthProvider());
      const token=await user.getIdToken();
      stage='consulta';
      const result=await fetch('/api/window-status',{method:'POST',redirect:'error',cache:'no-store',
        credentials:'same-origin',headers:{'X-Raytech-Firebase-Authorization':'Bearer '+token}});
      if(result.headers.get('x-goog-iap-generated-response')){
        status.textContent='Sessão IAP indisponível · HTTP '+result.status+'.';
        return;
      }
      status.textContent=result.ok&&(await result.json()).state==='protected'
        ?'HTTP 200 · Monitor protegido. Abertura desativada.'
        :'Acesso indisponível · HTTP '+result.status+'.';
    }catch{
      status.textContent=stage==='Firebase'
        ?'Não foi possível concluir o login Firebase.'
        :'Não foi possível consultar o estado. Reabra a página pelo IAP.';
    }finally{
      await signOut(auth).catch(()=>{});
      button.disabled=false;
    }
  });
}catch{
  status.textContent='Configuração indisponível.';
}
