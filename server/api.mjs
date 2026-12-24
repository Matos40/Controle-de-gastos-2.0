import { randomUUID } from 'node:crypto';
import { PAGE_SIZE, PRESENCE_MS, publicAccount, QuotaReached, unavailable } from './usage.mjs';

const uidPattern = /^[\w-]{1,128}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const geminiKeyPattern = /^(?:[A-Za-z0-9_-]{15,200}|AQ\.[A-Za-z0-9_-]{15,197})$/;
const imageLimit = 10 * 1024 * 1024;
const bodyLimit = Math.ceil(imageLimit / 3) * 4 + 512;
const types = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);
const mimeChecks = {
  'application/pdf': bytes => /^%PDF-\d\.\d$/.test(bytes.subarray(0, 8).toString('ascii')),
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/jpeg': bytes => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
  'image/webp': bytes => bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
};

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function json(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(data));
}

async function readBody(req, limit) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new ApiError(415, 'JSON_REQUIRED');
  }
  if (Number(req.headers['content-length']) > limit) throw new ApiError(413, 'REQUEST_TOO_LARGE');
  const chunks = [];
  let received = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    received += chunk.length;
    if (received > limit) throw new ApiError(413, 'REQUEST_TOO_LARGE');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Corpo inválido. */ }
  throw new ApiError(400, 'INVALID_JSON');
}

function readInvoice({ mimeType, image }) {
  if (!types.has(mimeType) || typeof image !== 'string' || image.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) throw new ApiError(400, 'INVALID_INVOICE');
  const bytes = Buffer.from(image, 'base64');
  if (bytes.length > imageLimit) throw new ApiError(413, 'REQUEST_TOO_LARGE');
  if (!mimeChecks[mimeType](bytes)) throw new ApiError(400, 'INVALID_INVOICE');
  return { mimeType, data: image };
}

function page(rows, project, cursor) {
  const shown = rows.slice(0, PAGE_SIZE);
  return { rows: shown.map(project), next: rows.length > PAGE_SIZE ? cursor(shown.at(-1)) : null };
}

function visibleCall({ id, uid, captureId, attempt, model, format, startedAt, status, httpStatus, mock, cost }) {
  return { id, uid, captureId, attempt, model, format, startedAt, status, httpStatus, mock, cost };
}

export function createApi({ auth, store, provider, origin, emulator = false, now = Date.now, enabled = true, simulationProvider = null }) {
  async function claims(req) {
    const match = /^Bearer ([\w.-]{1,8192})$/.exec(req.headers.authorization ?? '');
    if (!match) throw new ApiError(401, 'AUTH_REQUIRED');
    let token;
    try { token = await auth.verifyIdToken(match[1], true); }
    catch (error) {
      if (['auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired',
        'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found',
        'auth/invalid-credential'].includes(error?.code)) throw new ApiError(401, 'AUTH_REQUIRED');
      throw error;
    }
    const expectedProvider = emulator ? 'password' : 'google.com';
    if (!uidPattern.test(token?.uid ?? '') || token.firebase?.sign_in_provider !== expectedProvider ||
        token.email_verified !== true) throw new ApiError(403, 'ACCOUNT_REQUIRED');
    return token;
  }

  async function capture(req, uid, runner = provider, ownerOnly = false) {
    const key = req.headers['x-raytech-gemini-key'];
    if (!runner.mock && !geminiKeyPattern.test(key ?? '')) throw new ApiError(400, 'KEY_REQUIRED');
    const body = await readBody(req, bodyLimit);
    if (typeof body.captureId !== 'string' || !uuidPattern.test(body.captureId)) throw new ApiError(400, 'INVALID_ID');
    const captureId = body.captureId.toLowerCase();
    const invoice = readInvoice(body);
    const format = invoice.mimeType === 'application/pdf' ? 'pdf' : 'image';
    const admission = await store.startCapture(uid, captureId, now(), runner.mock, format, ownerOnly);
    if (admission === 'forbidden') throw new ApiError(403, 'ACCESS_DENIED');
    if (admission === 'duplicate') throw new ApiError(409, 'DUPLICATE_CAPTURE');

    let status = 'failed';
    try {
      for (const [index, model] of runner.models.entries()) {
        const id = randomUUID();
        const started = await store.startCall({
          id, uid, captureId, attempt: index + 1, model, format, mock: runner.mock,
          startedAt: now(), status: 'started', cost: unavailable
        }, ownerOnly);
        if (!started) throw new ApiError(403, 'ACCESS_DENIED');
        let result;
        try { result = await runner.send(model, invoice, key); }
        catch { result = { status: 'unverified', retry: false, usage: null, cost: unavailable }; }
        await store.finishCall(uid, id, {
          status: result.status, finishedAt: now(), httpStatus: result.httpStatus ?? null,
          usage: result.usage, cost: result.cost
        });
        if (result.status === 'succeeded') {
          status = 'succeeded';
          return { items: result.items, mock: runner.mock };
        }
        if (!result.retry) break;
      }
      throw new ApiError(502, 'CAPTURE_FAILED');
    } finally {
      await store.endCapture(uid, captureId, status);
    }
  }

  async function route(req, path) {
    const token = await claims(req);
    const uid = token.uid;
    if (path === 'presence') {
      const session = await store.presence(uid, now());
      if (!session) throw new ApiError(403, 'ACCESS_DENIED');
      return { ...session, mock: provider.mock };
    }
    const identity = await store.identity(uid);
    if (identity.profile?.blocked !== false) throw new ApiError(403, 'ACCESS_DENIED');
    if (path === 'capture-simulated') {
      if (identity.role !== 'owner' || !simulationProvider?.mock) throw new ApiError(403, 'SIMULATION_UNAVAILABLE');
      return capture(req, uid, simulationProvider, true);
    }
    if (path === 'capture') {
      if (identity.profile.plan !== 'premium' && !identity.role) throw new ApiError(403, 'ACCESS_DENIED');
      return capture(req, uid);
    }
    if (!identity.role) throw new ApiError(403, 'ACCESS_DENIED');
    await store.admitAdmin(now());
    if (path === 'overview') return {
      ...await store.overview(), presenceMs: PRESENCE_MS,
      ownerSimulation: identity.role === 'owner' && simulationProvider?.mock === true
    };
    const { after, target } = await readBody(req, 1024);
    if (path === 'users') {
      if (after != null && (typeof after !== 'string' || !uidPattern.test(after))) throw new ApiError(400, 'INVALID_CURSOR');
      return page(await store.users(after, PAGE_SIZE + 1),
        row => publicAccount(row.uid, row.profile, row.summary, now()), row => row.uid);
    }
    if (target != null && (typeof target !== 'string' || !uidPattern.test(target))) throw new ApiError(400, 'INVALID_ID');
    if (after != null && (typeof after !== 'string' || !uuidPattern.test(after))) throw new ApiError(400, 'INVALID_CURSOR');
    const account = target ? await store.user(target) : null;
    if (target && !account) throw new ApiError(404, 'ACCOUNT_NOT_FOUND');
    const rows = await store.history(target, after, PAGE_SIZE + 1);
    if (!rows) throw new ApiError(400, 'INVALID_CURSOR');
    return {
      ...page(rows, visibleCall, row => row.id),
      account: account ? publicAccount(account.uid, account.profile, account.summary, now()) : null
    };
  }

  return async (req, res, pathname) => {
    const match = /^\/api\/smart-admin\/(presence|capture|capture-simulated|overview|users|calls)$/.exec(pathname);
    try {
      if (!match) throw new ApiError(404, 'NOT_FOUND');
      const requestOrigin = req.headers.origin;
      if (requestOrigin && requestOrigin !== origin) throw new ApiError(403, 'ORIGIN_DENIED');
      res.setHeader('Vary', 'Origin');
      if (requestOrigin === origin) res.setHeader('Access-Control-Allow-Origin', origin);
      if (req.method === 'OPTIONS') {
        if (requestOrigin !== origin || req.headers['access-control-request-method'] !== 'POST') {
          throw new ApiError(403, 'ORIGIN_DENIED');
        }
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Raytech-Gemini-Key',
          'Cache-Control': 'no-store'
        }).end();
        return;
      }
      if (req.method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED');
      if (!enabled) throw new ApiError(410, 'SUSPENDED');
      json(res, 200, await route(req, match[1]));
    } catch (error) {
      if (error.status === 413) {
        res.setHeader('Connection', 'close');
        req.resume();
      }
      if (error instanceof ApiError) json(res, error.status, { error: error.message });
      else if (error instanceof QuotaReached) json(res, 429, { error: 'QUOTA_REACHED' });
      else {
        // Erros do SDK ou do provedor podem conter cabeçalhos ou conteúdo.
        json(res, 503, { error: 'SERVICE_UNAVAILABLE' });
      }
    }
  };
}
