import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const button=document.querySelector('#consult');
const status=document.querySelector('#status');
try {
  const response=await fetch('./config.json',{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const {origin,endpoint,firebase}=await response.json();
  const url=new URL(endpoint);
  if(origin!==location.origin||location.protocol!=='https:'||url.protocol!=='https:'||
    url.username||url.password||url.search||url.hash||url.pathname!=='/api/workspaceInvoiceMonitorAdmin'||
    firebase?.projectId!=='raytech-cg-producao'||firebase.authDomain!=='raytech-cg-producao.firebaseapp.com')
    throw Error();
  const auth=initializeAuth(initializeApp(firebase),{persistence:inMemoryPersistence,
    popupRedirectResolver:browserPopupRedirectResolver});
  status.textContent='Pronto para uma consulta.';
  button.disabled=false;
  button.addEventListener('click',async()=>{
    button.disabled=true;
    status.textContent='Aguardando autenticação e resposta.';
    try {
      const {user}=await signInWithPopup(auth,new GoogleAuthProvider());
      const result=await fetch(url,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+await user.getIdToken()},
        body:JSON.stringify({period:new Date().toISOString().slice(0,7),uids:[]})});
      if(!result.ok){status.textContent='Consulta recusada (HTTP '+result.status+').';return;}
      const data=await result.json();
      status.textContent=data.state==='absent'?'HTTP 200 · Sem registros para o período.':
        'HTTP 200 · Resposta recebida. Confira a cobertura antes de interpretar o resumo.';
    } catch {
      status.textContent='A consulta não foi confirmada. Nenhuma nova tentativa será enviada nesta página.';
    } finally {
      await signOut(auth).catch(()=>{});
    }
  },{once:true});
} catch {
  status.textContent='Configuração do ensaio indisponível.';
}
