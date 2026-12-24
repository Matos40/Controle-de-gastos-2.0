// Gateway oficial de telemetria. O desligamento operacional fica no serviço.
export const telemetryOrigin = 'https://raytech-smart-admin-oficial-761761828111.us-central1.run.app';

const messages = {
  AUTH_REQUIRED: 'Entre na conta do Raytech para continuar.',
  ACCOUNT_REQUIRED: 'Use uma conta Google verificada do Raytech.',
  ACCESS_DENIED: 'Acesso não autorizado.',
  KEY_REQUIRED: 'Configure sua chave Gemini em Opções.',
  INVALID_INVOICE: 'Selecione uma imagem ou PDF válido.',
  REQUEST_TOO_LARGE: 'Selecione um arquivo de até 10 MB.',
  SIMULATION_UNAVAILABLE: 'A captura de teste está desativada ou exige uma conta Owner.',
  CAPTURE_FAILED: 'A IA não conseguiu extrair os lançamentos.',
  DUPLICATE_CAPTURE: 'Essa captura já foi enviada.',
  QUOTA_REACHED: 'O limite mensal do Smart Admin foi atingido.',
  SUSPENDED: 'O gateway do Smart Admin está suspenso.',
  SERVICE_UNAVAILABLE: 'Serviço temporariamente indisponível.'
};

export function createSmartAdminTelemetry({ origin = telemetryOrigin, uid, getSession, transport = fetch }) {
  if (origin == null) return null;
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== 'https:') throw Error('Origem do Smart Admin inválida');

  async function request(action, body = {}, { key, signal, session = getSession() } = {}) {
    function assertSession() {
      if (!session || session.uid !== uid || session !== getSession()) throw Error(messages.AUTH_REQUIRED);
      signal?.throwIfAborted();
    }
    assertSession();
    const token = await session.getIdToken();
    assertSession();
    const timeout = AbortSignal.timeout(action.startsWith('capture') ? 90_000 : 12_000);
    let response;
    try {
      response = await transport(origin + '/api/smart-admin/' + action, {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
        headers: {
          'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
          ...(key ? { 'X-Raytech-Gemini-Key': key } : {})
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout
      });
    } catch {
      assertSession();
      throw Error(messages.SERVICE_UNAVAILABLE);
    }
    const result = await response.json().catch(() => null);
    assertSession();
    if (!response.ok || !result) throw Error(messages[result?.error] ?? messages.SERVICE_UNAVAILABLE);
    return result;
  }

  return {
    presence: signal => request('presence', {}, { signal }),
    overview: () => request('overview'),
    users: after => request('users', { after }),
    calls: (target, after) => request('calls', { target, after }),
    async capture({ image, mimeType, key, signal, simulate = false }) {
      const session = getSession();
      const body = { captureId: crypto.randomUUID(), image, mimeType };
      if (simulate) return request('capture-simulated', body, { signal, session });
      const info = await request('presence', {}, { signal, session });
      return request('capture', body,
        { key: info.mock ? null : key, signal, session });
    }
  };
}

export function startSmartAdminPresence(client) {
  const controller = new AbortController();
  let pending = false;
  async function send() {
    if (document.hidden || navigator.onLine === false || pending || controller.signal.aborted) return;
    pending = true;
    try { await client.presence(controller.signal); }
    catch { /* O servidor expira o último sinal quando o cliente está indisponível. */ }
    finally { pending = false; }
  }
  document.addEventListener('visibilitychange', send, { signal: controller.signal });
  window.addEventListener('online', send, { signal: controller.signal });
  const timer = setInterval(send, 60_000);
  void send();
  return () => {
    controller.abort();
    clearInterval(timer);
  };
}
