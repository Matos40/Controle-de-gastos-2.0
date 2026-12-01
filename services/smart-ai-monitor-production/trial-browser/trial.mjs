import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const button=document.querySelector('#consult');
const status=document.querySelector('#status');
try {
  const response=await fetch('./config.json',{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const {origin,firebase}=await response.json();
  if(origin!==location.origin||location.protocol!=='https:'||
    firebase?.projectId!=='raytech-cg-producao'||firebase.authDomain!=='raytech-cg-producao.firebaseapp.com')
    throw Error();
  const auth=initializeAuth(initializeApp(firebase),{persistence:inMemoryPersistence,
    popupRedirectResolver:browserPopupRedirectResolver});
  status.textContent='Pronto para entrar com Google.';
  button.disabled=false;
  button.addEventListener('click',async()=>{
    button.disabled=true;
    status.textContent='Aguardando autenticação.';
    try {
      await signInWithPopup(auth,new GoogleAuthProvider());
      await signOut(auth);
      status.textContent='Login confirmado e sessão encerrada. Consulta desativada.';
    } catch {
      status.textContent='Não foi possível confirmar o login. Recarregue a página para tentar novamente.';
    } finally {
      await signOut(auth).catch(()=>{});
    }
  },{once:true});
} catch {
  status.textContent='Configuração do ensaio indisponível.';
}
