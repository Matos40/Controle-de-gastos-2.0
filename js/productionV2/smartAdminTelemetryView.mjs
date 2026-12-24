const time = value => value == null ? 'Sem acesso registrado' : new Date(value).toLocaleString('pt-BR');
const number = new Intl.NumberFormat('pt-BR');
const usd = new Intl.NumberFormat('pt-BR', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 9
});
const money = nano => usd.format(nano / 1e9);
const status = {
  active: 'Ativa', blocked: 'Bloqueada', unknown: 'Indefinido',
  started: 'Envio em aberto', succeeded: 'Concluída', rejected: 'Recusada',
  invalid_output: 'Resposta inválida', unverified: 'Entrega incerta'
};
const costKind = { estimated: 'Estimado', confirmed: 'Confirmado' };

function add(parent, tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function button(parent, label, action) {
  const node = add(parent, 'button', label, 'admin-action');
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function table(parent, columns) {
  const frame = add(parent, 'div', null, 'smart-admin-table-wrap');
  frame.tabIndex = 0;
  const node = add(frame, 'table');
  const header = add(add(node, 'thead'), 'tr');
  for (const title of columns) add(header, 'th', title).scope = 'col';
  return add(node, 'tbody');
}

function costs(totals, kind) {
  return totals[kind] ? money(totals[kind + 'Nano']) : '—';
}

function metrics(parent, totals, accounts) {
  const list = add(parent, 'div', null, 'admin-stats');
  const values = [
    ['Capturas solicitadas', number.format(totals.captures)],
    ['Tentativas no provedor', number.format(totals.calls)],
    ['Custo confirmado', costs(totals, 'confirmed')],
    ['Custo estimado', costs(totals, 'estimated')],
    ['Custo indisponível', number.format(totals.unavailable) + ' tentativa(s)']
  ];
  if (accounts != null) values.unshift(['Contas cadastradas', number.format(accounts)]);
  for (const [label, value] of values) {
    const card = add(list, 'section', null, 'admin-stat');
    add(card, 'h3', label);
    add(card, 'strong', value);
  }
}

function paintAccount(parent, account) {
  add(parent, 'h3', account.name || account.email || account.uid);
  const plan = { free: 'Free', premium: 'Premium' }[account.plan] ?? 'Plano indefinido';
  add(parent, 'p', [account.email, plan, status[account.status], account.online ? 'Online' : 'Offline',
    'Último acesso · ' + time(account.lastAccess)].filter(Boolean).join(' · '));
}

export function mountSmartAdminTelemetry(client, simulate) {
  const section = document.createElement('details');
  section.className = 'v3467-ai smart-admin-telemetry';
  add(section, 'summary', 'Presença e capturas');
  const navigation = add(section, 'nav', null, 'smart-admin-controls');
  navigation.setAttribute('aria-label', 'Presença e capturas');
  const tabs = Object.fromEntries(Object.entries({
    overview: 'Visão geral', users: 'Presença por usuário', calls: 'Chamadas registradas'
  }).map(([action, label]) => [action, button(navigation, label, () => load({ action }))]));
  button(navigation, 'Atualizar', () => load(current));
  const notice = add(section, 'p');
  notice.setAttribute('role', 'status');
  const content = add(section, 'div', null, 'smart-admin-telemetry-content');
  let current = { action: 'overview' };
  let request = 0;

  async function load(query, refresh = false) {
    const id = ++request;
    current = query;
    const { action, target, after } = query;
    for (const [key, tab] of Object.entries(tabs)) tab.setAttribute('aria-pressed', String(key === (target ? 'users' : action)));
    if (!refresh) {
      notice.textContent = 'Consultando…';
      content.replaceChildren();
    }
    content.setAttribute('aria-busy', 'true');
    try {
      const data = action === 'overview' ? await client.overview()
        : action === 'users' ? await client.users(after)
        : await client.calls(target, after);
      if (id !== request || !section.open || !section.isConnected) return;
      content.replaceChildren();
      notice.textContent = '';
      if (action === 'overview') {
        metrics(content, data.totals, data.accounts);
        if (data.ownerSimulation === true) button(content, 'Simular captura de teste', simulate);
        add(content, 'p', 'A presença expira em ' + data.presenceMs / 1000 + ' segundos. Consulte a aba Usuários.');
        add(content, 'p', 'A contagem começa com a ativação do Smart Admin. Capturas podem gerar várias tentativas. Estimativas em USD usam a tabela de referência configurada.');
        return;
      }
      if (action === 'users') {
        if (!data.rows.length) add(content, 'p', 'Nenhuma conta nesta página.');
        else {
          const rows = table(content, ['Conta', 'Presença', 'Último acesso', 'Status', 'Plano', 'Capturas', 'Histórico']);
          for (const account of data.rows) {
            const row = add(rows, 'tr');
            const identity = add(row, 'td', account.name || account.email || account.uid);
            if (account.name && account.email) add(identity, 'small', account.email);
            add(row, 'td', account.online ? 'Online' : 'Offline', account.online ? 'smart-admin-online' : '');
            add(row, 'td', time(account.lastAccess));
            add(row, 'td', status[account.status]);
            add(row, 'td', { free: 'Free', premium: 'Premium' }[account.plan] ?? '—');
            add(row, 'td', number.format(account.totals.captures));
            button(add(row, 'td'), 'Ver chamadas', () => load({ action: 'calls', target: account.uid }));
          }
        }
      } else {
        if (data.account) {
          button(content, 'Voltar a usuários', () => load({ action: 'users' }));
          paintAccount(content, data.account);
          metrics(content, data.account.totals);
        }
        if (!data.rows.length) add(content, 'p', 'Nenhuma tentativa registrada nesta página.');
        else {
          const columns = ['Data', 'Usuário (UID)', 'Captura', 'Formato', 'Tentativa', 'Modelo', 'Resultado', 'Custo'];
          const rows = table(content, columns);
          for (const call of data.rows) {
            const row = add(rows, 'tr');
            add(row, 'td', time(call.startedAt));
            add(row, 'td', call.uid);
            add(row, 'td', call.captureId);
            add(row, 'td', { pdf: 'PDF', image: 'Imagem' }[call.format] ?? '—');
            add(row, 'td', number.format(call.attempt));
            add(row, 'td', call.model + (call.mock ? ' · Simulação' : ''));
            add(row, 'td', status[call.status] + (call.httpStatus ? ' · HTTP ' + call.httpStatus : ''));
            const cost = costKind[call.cost.kind];
            add(row, 'td', cost ? cost + ' · ' + money(call.cost.usdNano) : 'Indisponível');
          }
        }
      }
      if (after || data.next) {
        const controls = add(content, 'div', null, 'smart-admin-controls');
        if (after) button(controls, 'Primeira página', () => load({ action, target }));
        if (data.next) button(controls, 'Próxima página', () => load({ action, target, after: data.next }));
      }
    } catch (error) {
      if (id === request && section.open) notice.textContent = error.message;
    } finally {
      if (id === request) content.removeAttribute('aria-busy');
    }
  }

  section.addEventListener('toggle', () => {
    if (section.open) void load(current);
    else request++;
  });
  const timer = setInterval(() => {
    if (current.action === 'users' && !current.target && section.open && !document.hidden && !content.contains(document.activeElement)) void load(current, true);
  }, 45_000);
  return {
    element: section,
    dispose() {
      request++;
      clearInterval(timer);
    }
  };
}
