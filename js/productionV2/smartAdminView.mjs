import {accountLabel, filterAccounts} from './smartAdminIdentity.mjs';

const keys=['minute','day','month'];
const names={minute:'Minuto',day:'Dia',month:'Mês'};
const plans = {owner: 'Owner', admin: 'Admin', premium: 'Premium', free: 'Free'};
function el(tag, text = '', cls = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
}
function button(text, click) {
  const node = el('button', text, 'admin-action');
  node.type = 'button';
  node.onclick = click;
  return node;
}
function selector(label, options) {
  const node = el('select');
  node.setAttribute('aria-label', label);
  for (const [value, text] of options) {
    const option = el('option', text);
    option.value = value;
    node.append(option);
  }
  return node;
}
function renderConsumption(account) {
  if(account.monitorUsage?.state==='absent')return el('p','Sem registros de consumo para esta conta no mês UTC.');
  if(account.monitorUsage&&!Number.isSafeInteger(account.monitorUsage.reads))return el('p','Consumo indisponível para esta conta no mês UTC.');
  if(account.monitorUsage){
    const row=account.monitorUsage;
    return el('p',`${row.coverageIncomplete?'Cobertura incompleta · ':''}Requisições: ${row.requests} · leituras: ${row.reads} · faturas concluídas: ${row.completed} · tokens informados: ${row.tokensReported ?? 'desconhecidos'}${row.tokenState==='partial'?' (parcial)':''}`);
  }
  if (!account.usage) {
    const unavailable=el('div','','v345-usage');
    unavailable.append(el('p',account.usageUnavailable?'Consumo indisponível · leitor desativado no Spark online':'Sem cota de leitor'));
    if(account.limits)for(const key of keys)unavailable.append(el('p',names[key]+' UTC · limite configurado: '+account.limits[key]));
    return unavailable;
  }
  if(!account.limits)return el('p','Sem cota de leitor');
  const node = el('div', '', 'v345-usage');
  node.setAttribute('aria-label', 'Consumo do leitor simulado');
  if(account.readerEnabled===false)node.append(el('p','Leitor indisponível · histórico de consumo'));
  if(account.outcome){const x=account.outcome.month;node.append(el('p','Reservadas: '+x.reserved+' · Concluídas: '+x.completed+' · Falhas: '+x.failed+' · Pendentes: '+x.pending));}
  for (const key of keys) {
    const count = account.usage[key];
    const cap = account.limits[key];
    const label = el('label', names[key] + ' UTC · ' + count + '/' + cap);
    const meter = document.createElement('progress');
    meter.setAttribute('aria-label', names[key] + ' UTC');
    meter.max = cap;
    meter.value = count;
    label.append(meter);
    node.append(label);
  }
  return node;
}
function safeDate(v){try{const d=v instanceof Date?v:v?.toDate?.();return d instanceof Date&&Number.isFinite(d.getTime())?d.toLocaleString('pt-BR'):'—';}catch{return '—';}}
function accountAvatar(account) {
  const initials = accountLabel(account).trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const avatar = el('span', initials, 'v345-admin-avatar');
  avatar.setAttribute('aria-hidden', 'true');
  if (account.photo) {
    try {
      const url = new URL(account.photo);
      if (url.protocol === 'https:' && /(^|\.)googleusercontent\.com$/.test(url.hostname) && !url.username && !url.password) {
        const img = el('img');
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.onload = () => avatar.replaceChildren(img);
        img.src = url.href;
      }
    } catch {}
  }
  return avatar;
}
export function mountAdmin({api, role, uid}) {
  const host = document.getElementById('smartAdminHost');
  const open = document.getElementById('smartAdminOpen');
  let serial = 0, alive = true;
  let filters = {search:'',plan:'',state:'',admins:false};
  const close = () => {
    serial++;
    host.querySelectorAll('dialog[open]').forEach(d=>d.close());
    host.hidden = true;
    host.replaceChildren();
    const profile = open.closest('details');
    if (profile) profile.querySelector('summary')?.focus();
    else open.focus();
  };

  function edit(account, status, epoch) {
    const dialog = el('dialog', '', 'v345-dialog admin-detail-dialog');
    const title = el('h2', accountLabel(account));
    title.id = 'v345EditTitle';
    dialog.setAttribute('aria-labelledby', title.id);
    const locked = account.protected || account.uid === uid || ['owner','admin'].includes(account.role);
    const header = el('header', '', 'admin-detail-header');
    const identity = el('div');
    const badges = el('div', '', 'admin-detail-badges');
    const planBadge = el('span', plans[account.plan] || '—', 'v3467-plan');
    planBadge.dataset.value = account.plan;
    const stateBadge = el('span', account.blocked ? 'Bloqueada' : 'Ativa', 'v3467-state');
    stateBadge.dataset.blocked = String(account.blocked);
    badges.append(el('span', plans[account.role] || 'Usuário'), planBadge, stateBadge);
    identity.append(title, badges);
    const dismiss = button('×', () => dialog.close());
    dismiss.setAttribute('aria-label', 'Fechar');
    header.append(accountAvatar(account), identity, dismiss);

    const details = el('dl', '', 'v3467-details');
    const uidValue = el('dd', '', 'admin-detail-uid');
    const uidText = el('code', account.uid);
    const copyStatus = el('span', '', 'admin-detail-copy-status');
    copyStatus.setAttribute('role', 'status');
    const copy = button('Copiar', async () => {
      try {
        await navigator.clipboard.writeText(account.uid);
        copyStatus.textContent = 'UID copiado.';
      } catch {
        uidValue.classList.add('admin-detail-uid-expanded');
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(uidText);
        selection.removeAllRanges();
        selection.addRange(range);
        copyStatus.textContent = 'Não foi possível copiar. O UID está selecionado para cópia manual.';
      }
    });
    copy.setAttribute('aria-label', 'Copiar UID');
    uidValue.append(uidText, copy, copyStatus);
    details.append(el('dt', 'E-mail'), el('dd', account.email || '—'), el('dt', 'UID'), uidValue);
    for (const [label, value] of [['Cadastro', account.createdAt], ['Último acesso', account.lastAccess]]) {
      details.append(el('dt', label), el('dd', safeDate(value)));
    }
    const usage=el('section','','v3467-ai');usage.append(el('h3','Smart AI Usage'),renderConsumption(account));
    const information = el('div', '', 'admin-detail-information');
    information.append(details, usage);
    const form = el('form', '', 'v345-edit');
    const columns = el('div', '', 'admin-detail-columns');
    columns.append(information);
    const plan = selector('Plano', [['free', 'Free'], ['premium', 'Premium']]);
    plan.value = account.plan;
    const blocked = selector('Situação', [['false', 'Ativa'], ['true', 'Bloqueada']]);
    blocked.value = String(account.blocked);

    const limits = Object.fromEntries(keys.map(key => {
      const input = el('input');
      input.type = 'number';
      input.min = 1;
      input.max = 10000;
      input.required = true;
      input.value = account.limits?.[key] ?? {minute: 3, day: 20, month: 100}[key];
      const label = el('label', names[key] + ' UTC');
      label.append(input);
      return [key, {input, label}];
    }));
    const message = el('p');
    message.setAttribute('role', 'status');
    const cancel = button('Cancelar', () => dialog.close());
    const save = button('Salvar alterações');
    save.type = 'submit';
    form.onsubmit = async event => {
      event.preventDefault();
      if (locked || save.disabled || !alive || epoch!==serial) return;
      const values=Object.fromEntries(keys.map(key=>[key,limits[key].input.valueAsNumber]));
      if(!keys.every(key=>Number.isInteger(values[key])&&values[key]>=1&&values[key]<=10000)||values.minute>values.day||values.day>values.month){message.textContent='Cotas inválidas: minuto ≤ dia ≤ mês.';return;}
      save.disabled = true;
      cancel.disabled = true;
      try {
        await api.change(account.uid, {plan: plan.value, blocked: blocked.value === 'true',limits:values});
        if (epoch === serial) {
          dialog.close();
          await load('Alterações salvas.');
        }
      } catch {
        message.textContent = 'A alteração foi recusada ou a conexão está indisponível.';
      } finally { save.disabled = false; cancel.disabled = false; }
    };
    dialog.addEventListener('close', () => dialog.remove(), {once: true});
    dialog.append(header);
    if (locked) {
      columns.append(el('p', 'Conta protegida', 'v345-protected'));
      dialog.append(columns);
    } else {
      const settings = el('div', '', 'admin-detail-settings');
      const planLabel = el('label', 'Plano');
      planLabel.append(plan);
      const stateLabel = el('label', 'Situação');
      stateLabel.append(blocked);
      const quotas = el('fieldset', '', 'admin-detail-quotas');
      quotas.append(el('legend', 'Limites de IA'));
      const quotaFields = el('div', '', 'admin-detail-quota-fields');
      quotaFields.append(...keys.map(key => limits[key].label));
      quotas.append(quotaFields);
      settings.append(planLabel, stateLabel, quotas);
      columns.append(settings);
      const actions = el('footer', '', 'admin-detail-actions');
      actions.append(cancel, save);
      form.append(columns, message, actions);
      dialog.append(form);
    }
    status.after(dialog);
    dialog.showModal();
  }

  async function load(message) {
    if(!alive)return;
    const epoch = ++serial;
    host.hidden = false;
    const status = el('p', 'Carregando…');
    status.setAttribute('role', 'status');
    const exit = button('Fechar', close);
    exit.classList.add('v345-admin-close');
    exit.textContent = '×';
    exit.setAttribute('aria-label', 'Fechar painel administrativo');
    const heading = el('div', '', 'v345-admin-heading');
    const title = el('div');
    title.append(el('h2', 'Smart Admin · ' + plans[role]), el('p', 'Gerenciamento de usuários e acesso', 'v345-admin-subtitle'));
    heading.append(title, exit);
    host.replaceChildren(heading, status);
    exit.focus();
    try {
      if (!await api.role()) throw Error('ADMIN_DENIED');
      const [accounts,auditResult]=await Promise.all([api.list(),api.audit().then(value=>({value}),()=>({unavailable:true}))]);
      if(epoch!==serial)return;
      const metrics=api.monitorPage?null:await api.monitor(accounts.map(account=>account.uid)).catch(()=>({unavailable:true}));
      const audit=auditResult.value??[];
      if (epoch !== serial) return;
      status.textContent = (typeof message === 'string' ? message + ' ' : '') + accounts.length + ' contas nesta amostra, até 100.';
      const stats = el('div', '', 'admin-stats');
      for (const [label, value] of [
        ['Usuários', accounts.length],
        ['Ativas', accounts.filter(a => !a.blocked).length],
        ['Bloqueadas', accounts.filter(a => a.blocked).length],
        ['Administradores', accounts.filter(a => a.role === 'owner' || a.role === 'admin').length],
        ['Free', accounts.filter(a => a.plan === 'free').length],
        ['Premium', accounts.filter(a => a.plan === 'premium').length],
      ]) {
        const card = el('button', '', 'admin-stat');
        card.type='button';card.dataset.filter=label;card.setAttribute('aria-pressed','false');
        card.append(el('small', label), el('strong', String(value)));
        stats.append(card);
      }
      const search = el('input');
      search.type = 'search';
      search.placeholder = 'Buscar nome ou e-mail';
      search.setAttribute('aria-label', 'Buscar contas');
      const plan = selector('Plano', [['', 'Todos os planos'], ['free', 'Free'], ['premium', 'Premium']]);
      const state = selector('Situação', [['', 'Todas as situações'], ['active', 'Ativas'], ['blocked', 'Bloqueadas']]);
      const tools = el('div', '', 'admin-tools');
      const roleFilter=selector('Função',[['','Todas as funções'],['admins','Administradores']]);
      tools.append(search, plan, state, roleFilter);
      search.value=filters.search;plan.value=filters.plan;state.value=filters.state;roleFilter.value=filters.admins?'admins':'';
      const monitor=el('details','','v3467-ai v3467-monitor');monitor.append(el('summary','Smart AI Monitor'));
      const consumption=el('section','','admin-stats');consumption.id='v3473Monitor';
      const pageRows=new Map();
      if(api.monitorPage){
        const month=el('input');
        month.type='month';
        month.value=new Date().toISOString().slice(0,7);
        month.setAttribute('aria-label','Mês UTC do consumo');
        const previous=el('button','Anterior','admin-action');
        const next=el('button','Próxima','admin-action');
        previous.type=next.type='button';
        const navigation=el('div','','raytech-monitor-toolbar');
        const monthField=el('label','','raytech-monitor-month');
        monthField.append(el('span','Mês de referência'),month);
        const paging=el('div','','raytech-monitor-paging');
        paging.append(previous,next);
        navigation.append(monthField,paging);
        const data=el('div','','raytech-monitor-data');
        data.setAttribute('aria-live','polite');
        consumption.append(navigation,data);
        let offset=0,query=0;
        const windowStatus=el('p','Monitor protegido.');
        windowStatus.setAttribute('aria-live','polite');
        const openWindow=el('button','Abrir janela de consulta','admin-action');
        const queryWindow=el('button','Consultar histórico','admin-action');
        const closeWindow=el('button','Encerrar janela','admin-action');
        for(const control of [openWindow,queryWindow,closeWindow]) control.type='button';
        if(api.monitorWindow){
          const controls=el('div','','raytech-monitor-paging');
          controls.append(openWindow,queryWindow,closeWindow);
          consumption.prepend(windowStatus,controls);
        }
        let deadline=0,windowBusy=false,windowTimer;
        const showWindow=(message='Monitor protegido.')=>{
          clearTimeout(windowTimer);
          const remaining=Math.max(0,Math.ceil((deadline-Date.now())/1000));
          if(remaining) windowStatus.textContent=`Janela aberta · ${remaining} s restantes`;
          else windowStatus.textContent=deadline?'Janela expirada.':message;
          openWindow.disabled=windowBusy||remaining>0;
          queryWindow.disabled=closeWindow.disabled=windowBusy||remaining===0;
          if(remaining&&monitor.open)windowTimer=setTimeout(()=>showWindow(message),1000);
        };
        const changeWindow=async action=>{
          if(windowBusy)return;
          windowBusy=true;
          showWindow();
          let message='Monitor protegido.';
          try{
            const result=await api.monitorWindow(action);
            if(epoch!==serial)return;
            deadline=result.state==='open'?result.deadline:0;
            if(result.status===401||result.status===403)message='Acesso negado. Confirme sua sessão Owner.';
            else if(result.status===409)message='Já existe uma janela ou o intervalo mínimo ainda está ativo.';
            else if(result.state==='expired')message='Janela expirada.';
            else if(result.status!==200||['arming','opening','closing'].includes(result.state))message='Janela indisponível.';
          }catch{
            deadline=0;
            message='Não foi possível confirmar o estado da janela.';
          }finally{
            windowBusy=false;
            if(epoch===serial)showWindow(message);
          }
        };
        if(api.monitorWindow){
          openWindow.addEventListener('click',()=>void changeWindow('open'));
          queryWindow.addEventListener('click',()=>void loadPage());
          closeWindow.addEventListener('click',()=>void changeWindow('close'));
          showWindow();
        }
        const loadPage=async()=>{
          if(api.monitorWindow&&Date.now()>=deadline)return;
          const period=month.value;
          if(!period)return;
          const id=++query;
          const clients=accounts.slice(offset,offset+20);
          previous.disabled=next.disabled=true;
          pageRows.clear();
          render();
          data.replaceChildren(el('p','Carregando histórico de consumo…'));
          try {
            const page=await api.monitorPage(period,clients.map(account=>account.uid));
            if(epoch!==serial||query!==id||!monitor.open)return;
            if(page.denied){
              data.replaceChildren(el('p','Acesso ao histórico negado. Confira sua sessão e a permissão Owner/Admin.'));
              return;
            }
            if(page.disabled){
              data.replaceChildren(el('p','Consulta de consumo desativada.'));
              return;
            }
            if(page.connectionError){
              data.replaceChildren(el('p','Erro de conexão ao consultar o histórico. Tente novamente.'));
              return;
            }
            if(page.suspended){
              data.replaceChildren(el('p','Consulta de consumo suspensa.'));
              return;
            }
            if(page.unavailable){
              data.replaceChildren(el('p','Consulta de consumo indisponível.'));
              return;
            }
            const byUid=new Map((page.observed?.rows??[]).map(row=>[row.uid,row]));
            const formatCounts=value=>value?.formats
              ? ` · ${value.formats.pdf} PDF · ${value.formats.image} imagem · ${value.formats.unknown} sem tipo`
              : ' · Tipo de arquivo desconhecido';
            for(const account of clients){
              const value=byUid.get(account.uid);
              pageRows.set(account.uid,value?{...value,coverageIncomplete:true}:{state:'unavailable'});
            }
            render();
            const rows=clients.map(account=>{
              const value=pageRows.get(account.uid);
              return el('p',`${account.name||account.email||'Cliente'} · ${Number.isSafeInteger(value?.reads)
                ? `${value.requests} requisições · ${value.reads} leituras · ${value.completed} faturas · ${value.failed} falhas · ${value.tokensReported??'—'} tokens informados${formatCounts(value)}`
                : value?.state==='absent'?'Sem registros':'Consumo indisponível'}`);
            });
            const total=page.observed?.total;
            const notice=el('p','Cobertura incompleta. Os números mostram somente o consumo registrado.','raytech-monitor-notice');
            const summary=el('section','','raytech-monitor-summary');
            summary.append(el('h3','Resumo parcial do aplicativo'));
            if(total){
              const values=[
                ['Requisições',total.requests],['Leituras',total.reads],
                ['Faturas concluídas',total.completed],['Tokens informados',total.tokensReported??'—']
              ];
              const cards=el('div','','raytech-monitor-cards');
              for(const [label,value] of values){
                const card=el('div','','raytech-monitor-card');
                card.append(el('span',label),el('strong',String(value)));
                cards.append(card);
              }
              summary.append(cards,el('p',formatCounts(total).replace(/^ · /,''),'raytech-monitor-formats'));
            }else summary.append(el('p',page.state==='absent'?'Sem registros para o mês UTC.':'Resumo do aplicativo indisponível para este mês.'));
            const details=el('section','','raytech-monitor-clients');
            details.append(el('h3','Histórico por cliente'),...rows);
            data.replaceChildren(notice,summary,el('p','Custo Gemini indisponível para estes registros.','raytech-monitor-cost'),details);
          }catch{
            if(epoch===serial&&query===id&&monitor.open){
              for(const account of clients)pageRows.set(account.uid,{state:'unavailable'});
              render();
              data.replaceChildren(el('p','Consulta de consumo indisponível.'));
            }
          }finally{
            if(epoch===serial&&query===id){
              previous.disabled=offset===0;
              next.disabled=offset+20>=accounts.length;
            }
          }
        };
        monitor.addEventListener('toggle',()=>{
          if(monitor.open){
            if(api.monitorWindow)void changeWindow('status');
            else void loadPage();
          }else{
            ++query;
            clearTimeout(windowTimer);
          }
        });
        month.addEventListener('change',()=>{offset=0;if(monitor.open)void loadPage();else{pageRows.clear();render();}});
        previous.addEventListener('click',()=>{offset=Math.max(0,offset-20);void loadPage();});
        next.addEventListener('click',()=>{offset+=20;void loadPage();});
      }
      const observed=metrics?.state==='unknown'&&metrics.observed?.total?metrics.observed:null;
      const displayed=observed??(metrics?.state==='available'?metrics:null);
      if(api.monitorPage){ /* The panel loads its own bounded page on demand. */ }
      else if(displayed?.total){
        if(observed)consumption.append(el('p','Cobertura incompleta. Os números abaixo mostram somente o consumo registrado.'));
        const {requests,reads,completed,failed,pending,tokensReported,tokenState}=displayed.total;
        consumption.append(el('p',`Mês UTC ${metrics.period} · ${requests} requisições · ${reads} leituras · ${completed} concluídas · ${failed} falhas · ${pending} pendentes`),
          el('p',tokensReported===null?'Tokens desconhecidos':`Tokens informados: ${tokensReported}${tokenState==='partial'?' (parcial)':''}`));
        monitor.append(el('p','Custo e orçamento indisponíveis.'));
      } else if(metrics?.state==='partial')consumption.append(el('p','Consumo parcial. O registro atingiu o limite de operações, e o total do mês não pode ser confirmado. Custo e orçamento indisponíveis.'));
      else if(metrics?.state==='absent')consumption.append(el('p','Sem registros de consumo no mês UTC. Custo e orçamento indisponíveis.'));
      else if(metrics?.state==='unknown')consumption.append(el('p','Consumo desconhecido. Os registros disponíveis não permitem confirmar o total. Custo e orçamento indisponíveis.'));
      else if(metrics?.reason==='operation_limit')consumption.append(el('p','Consulta de consumo indisponível por limite de operações. Custo e orçamento indisponíveis.'));
      else if(metrics?.unavailable||!metrics?.outcomes?.month||!metrics?.global?.used||!metrics?.global?.limits)consumption.append(el('p','Consumo e orçamento indisponíveis.'));
      else{const month=metrics.outcomes.month;for(const [label,value] of [['Reservadas',month.reserved],['Concluídas',month.completed],['Falhas',month.failed],['Pendentes',month.pending]]){const card=el('div','','admin-stat');card.append(el('small',label+' · mês UTC'),el('strong',String(value)));consumption.append(card);}monitor.append(el('p','Orçamento global simulado · mês: R$ '+(metrics.global.used.month/1000000).toFixed(2)+' / R$ '+(metrics.global.limits.month/1000000).toFixed(2)));}monitor.append(consumption);
      const rows = el('div');
      const monitorRows=new Map((Array.isArray(displayed?.rows)?displayed.rows:[]).map(row=>
        [row.uid,observed?{...row,coverageIncomplete:true}:row]));
      const render = () => {
        rows.replaceChildren();
        filters={search:search.value,plan:plan.value,state:state.value,admins:roleFilter.value==='admins'};
        const active=filters.admins&&!filters.plan&&!filters.state?'Administradores':!filters.admins&&filters.plan&&!filters.state?plans[filters.plan]:!filters.admins&&!filters.plan&&filters.state?(filters.state==='active'?'Ativas':'Bloqueadas'):!filters.admins&&!filters.plan&&!filters.state&&!filters.search?'Usuários':'';
        for(const card of stats.children)card.setAttribute('aria-pressed',String(card.dataset.filter===active));
        for (const account of filterAccounts(accounts, search.value, plan.value, state.value).filter(a=>!filters.admins||['owner','admin'].includes(a.role))) {
          const row = el('article', '', 'admin-row');
          row.dataset.plan = account.role || account.plan;
          
          const identity = el('div', '', 'v345-admin-identity');
          const avatar = accountAvatar(account);
          const name = el('div', '', 'v345-admin-name');
          name.append(el('strong', accountLabel(account)));name.title=accountLabel(account);
          identity.append(avatar, name);
          const email=el('span',account.email||'—','v3467-email');email.title=account.email||'';
          const roleTag=el('span',plans[account.role]||'Usuário','admin-row-role');
          roleTag.dataset.role=account.role||'';
          const planTag=el('span',plans[account.plan]||'—','v3467-plan');planTag.dataset.value=account.plan;
          const stateTag=el('span',account.blocked?'Bloqueada':'Ativa','v3467-state');stateTag.dataset.blocked=String(account.blocked);
          const monitorUsage=(api.monitorPage?pageRows:monitorRows).get(account.uid);
          const pageUsage=Number.isSafeInteger(monitorUsage?.reads)
            ? `${monitorUsage.reads} leit. / ${monitorUsage.formats?.pdf??'—'} PDF / ${monitorUsage.completed} concl.`
            : monitorUsage?.state==='absent'?'Sem registros':monitorUsage?'Indisponível':'—';
          const usage=el('span',api.monitorPage?pageUsage:monitorUsage?.state==='absent'?'—':monitorUsage?String(monitorUsage.reads):account.usage&&account.limits?account.usage.month+'/'+account.limits.month:'—','v3467-usage');
          usage.title=monitorUsage?.state==='absent'?'Sem registros de consumo':monitorUsage
            ?(monitorUsage.coverageIncomplete?'Leituras registradas no mês UTC · cobertura incompleta':'Leituras no mês UTC')
            :account.usage&&account.limits?'Consumo mensal UTC':'Consumo de IA indisponível';
          if(api.monitorPage)usage.title=Number.isSafeInteger(monitorUsage?.reads)
            ? `${monitorUsage.reads} leituras, ${monitorUsage.formats?.pdf??'quantidade de'} PDFs${monitorUsage.formats?'':' desconhecida'}, ${monitorUsage.completed} faturas concluídas. Cobertura incompleta.`
            : monitorUsage?pageUsage:'Consulte o Smart AI Monitor para este mês.';
          const detailButton=button('Exibir detalhes',()=>edit(monitorUsage?{...account,monitorUsage}:account,status,epoch));detailButton.setAttribute('aria-label','Exibir detalhes de '+accountLabel(account));
          row.append(identity,email,roleTag,planTag,stateTag,usage,detailButton);
          rows.append(row);
        }
        if (!rows.childElementCount) rows.append(el('p', 'Nenhuma conta encontrada.'));
      };
      search.oninput = plan.onchange = state.onchange = roleFilter.onchange = render;
      for(const card of stats.children)card.onclick=()=>{search.value='';plan.value='';state.value='';roleFilter.value='';switch(card.dataset.filter){case 'Ativas':state.value='active';break;case 'Bloqueadas':state.value='blocked';break;case 'Administradores':roleFilter.value='admins';break;case 'Free':plan.value='free';break;case 'Premium':plan.value='premium';break;}render();};
      render();
      rows.className = 'v345-admin-rows';
      const auditPanel = el('section', '', 'v345-audit');
      auditPanel.append(el('h3', 'Auditoria · últimos 100 registros'));
      const columns=el('div','','v3467-columns');for(const label of ['Usuário','E-mail','Função','Plano','Situação','Uso IA','Ação'])columns.append(el('span',label));
      host.append(stats, tools, monitor, columns, rows, auditPanel);
      const labels = new Map(accounts.map(a => [a.uid, accountLabel(a)]));
      for (const event of audit) {
        if(!event||typeof event.target!=='string'||typeof event.actor!=='string'||!['free','premium'].includes(event.beforePlan)||!['free','premium'].includes(event.afterPlan)||typeof event.afterBlocked!=='boolean'){auditPanel.append(el('p','Registro de auditoria inválido.'));continue;}
        const item = el('details');
        item.append(el('summary', (labels.get(event.target) || 'Conta') + ' · ' + event.beforePlan + ' → ' +
          event.afterPlan + ' · ' + (event.afterBlocked ? 'Bloqueada' : 'Ativa')),
          el('small', 'Operador ' + (labels.get(event.actor)||'Conta não identificada') + ' · ' + safeDate(event.at)));
        auditPanel.append(item);
      }
      if(auditResult.unavailable)auditPanel.append(el('p','Auditoria temporariamente indisponível. Reabra o painel para tentar novamente.'));
      else if (!audit.length) auditPanel.append(el('p', 'Nenhuma alteração registrada.', 'v345-audit-empty'));
    } catch (error) {
      if (epoch === serial) {
        const code=String(error?.code??error?.message??'');
        const denied=['ADMIN_DENIED','ACCESS_DENIED','permission-denied','UNAUTHENTICATED','SESSION_CHANGED'].includes(code);
        const transport=['unavailable','deadline-exceeded','AI_UNAVAILABLE','ADMIN_UNAVAILABLE','UNAVAILABLE'].includes(code);
        status.textContent=denied?'Acesso administrativo não autorizado.':transport?'Serviço administrativo temporariamente indisponível.':'Não foi possível carregar o painel administrativo. Reabra para tentar novamente.';
        console.warn('[Smart Admin] '+(denied?'AUTHORIZATION':transport?'SERVICE_UNAVAILABLE':'PANEL_LOAD_FAILED'));
      }
    }
  }

  open.hidden = false;
  const launch = () => { const profile = open.closest('details'); if (profile) profile.open = false; void load(); };
  open.addEventListener('click', launch);
  return () => {
    alive=false;
    close();
    open.hidden = true;
    open.removeEventListener('click', launch);
  };
}
