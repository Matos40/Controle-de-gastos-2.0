import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath, FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createApi } from './api.mjs';
import { mockProvider } from './provider.mjs';
import { firestoreStore } from './firestore-store.mjs';
import { accountPath, rolePath, PRESENCE_MS, unavailable } from './usage.mjs';

test('Smart Admin routes with emulator Auth, Firestore transactions and a simulated provider', async t => {
  const projectId = 'demo-raytech-smart-admin-oficial';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9189';
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';
  const run = randomUUID().slice(0, 8);
  const app = initializeApp({ projectId }, run);
  const auth = getAuth(app);
  const db = getFirestore(app);
  t.after(async () => { await db.terminate(); await deleteApp(app); });
  const password = 'emulator-testing';
  async function signIn(uid, plan, blocked = false) {
    const email = uid + '@example.test';
    await auth.createUser({ uid, email, password, emailVerified: true });
    if (plan) await db.collection(accountPath).doc(uid).set({ uid, plan, blocked, email });
    const response = await fetch('http://127.0.0.1:9189/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    assert.equal(response.status, 200);
    return (await response.json()).idToken;
  }
  const uid = { admin: run + '-admin', free: run + '-free', premium: run + '-premium', blocked: run + '-blocked' };
  const [admin, free, premium, blocked] = await Promise.all([
    signIn(uid.admin, 'free'), signIn(uid.free, 'free'), signIn(uid.premium, 'premium'),
    signIn(uid.blocked, 'premium', true)
  ]);
  await db.collection(rolePath).doc(uid.admin).set({ active: true, role: 'owner' });
  await db.collection(rolePath).doc(uid.blocked).set({ active: true, role: 'admin' });

  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n').toString('base64');
  const origin = 'https://matos40.github.io';
  let tries = 0;
  let clock = Date.now();
  const provider = {
    mock: false,
    models: ['gemini-test-rejected', 'gemini-test-ok'],
    async send(model, input) {
      assert.equal(input.data, input.mimeType === 'application/pdf' ? pdf : image);
      tries++;
      return model === 'gemini-test-rejected'
        ? { status: 'rejected', retry: true, httpStatus: 404, cost: unavailable, usage: null }
        : { status: 'succeeded', httpStatus: 200, items: [{ title: 'fixture-sensitive' }],
          cost: { kind: 'estimated', usdNano: 1234, tariff: 'fixture' }, usage: { input: 4, output: 2, cached: 0 } };
    }
  };
  const store = firestoreStore(db, { FieldPath, FieldValue });
  const api = createApi({ auth, store, provider, origin, emulator: true, now: () => clock });
  const server = createServer((req, res) => api(req, res, req.url));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port + '/api/smart-admin/';
  async function post(path, token, extra, options) {
    const headers = { 'Content-Type': 'application/json', Origin: origin,
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...options?.headers };
    const response = await fetch(root + path, {
      method: 'POST', headers, body: JSON.stringify(extra ?? {})
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return [response.status, await response.json()];
  }

  const cors = await fetch(root + 'capture', { method: 'OPTIONS', headers: {
    Origin: origin, 'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'authorization,content-type,x-raytech-gemini-key'
  } });
  assert.equal(cors.status, 204);
  assert.equal(cors.headers.get('access-control-allow-origin'), origin);
  const unknown = await signIn(run + '-unknown', null);
  assert.equal((await post('presence', unknown))[0], 403);
  assert.equal((await db.collection(accountPath).doc(run + '-unknown').get()).exists, false);

  for (const route of ['overview', 'users', 'calls']) {
    assert.equal((await post(route))[0], 401);
    assert.equal((await post(route, free))[0], 403);
    assert.equal((await post(route, premium))[0], 403);
    assert.equal((await post(route, blocked))[0], 403);
  }
  assert.equal((await post('presence', admin, {}, { headers: { Origin: 'https://example.test' } }))[0], 403);
  assert.equal((await post('presence', blocked))[0], 403);
  assert.equal((await post('presence', free))[1].plan, 'free');
  assert.equal((await post('presence', admin))[1].role, 'owner');
  assert.equal((await post('presence', premium))[1].plan, 'premium');
  assert.equal((await post('overview', admin))[1].totals.calls, 0);

  const request = { captureId: randomUUID(), image, mimeType: 'image/png' };
  const key = 'AQ.key-test-kept-in-memory';
  const legacyKey = 'legacy-key-test-kept-in-memory';
  const options = { headers: { 'X-Raytech-Gemini-Key': key } };
  assert.equal((await post('capture', free, request, options))[0], 403);
  assert.equal((await post('capture', premium, request, {
    headers: { 'X-Raytech-Gemini-Key': 'invalid.key-test-kept-in-memory' }
  }))[0], 400);
  assert.equal((await post('capture', premium, { ...request, image: 'AAAA' }, options))[0], 400);
  const outcomes = await Promise.all([post('capture', premium, request, options), post('capture', premium, request, options)]);
  assert.deepEqual(outcomes.map(([status]) => status).sort(), [200, 409]);
  assert.equal(outcomes.find(([status]) => status === 200)[1].items[0].title, 'fixture-sensitive');
  assert.equal(tries, 2);
  const [, overview] = await post('overview', admin);
  assert.deepEqual(overview.totals, {
    captures: 1, calls: 2, unavailable: 1, confirmed: 0, confirmedNano: 0, estimated: 1, estimatedNano: 1234
  });
  const [, history] = await post('calls', admin, { target: uid.premium });
  assert.equal(history.account.plan, 'premium');
  assert.equal(history.account.online, true);
  assert.deepEqual(history.account.totals, overview.totals);
  assert.deepEqual(new Set(history.rows.map(row => row.captureId)), new Set([request.captureId]));
  assert.deepEqual(history.rows.map(row => row.cost.kind).sort(), ['estimated', 'unavailable']);
  assert.ok(history.rows.every(row => row.format === 'image'));
  const [, users] = await post('users', admin);
  assert.equal(users.rows.find(row => row.uid === uid.admin).plan, 'free');
  assert.equal(users.rows.find(row => row.uid === uid.blocked).status, 'blocked');
  const [, remoteHistory] = await post('calls', admin);
  assert.equal(remoteHistory.rows.length, 2);
  assert.equal((await post('calls', admin, { target: uid.free, after: history.rows[0].id }))[0], 400);
  assert.equal((await post('calls', admin, { target: uid.premium, after: history.rows[0].id }))[1].rows.length, 1);

  const pdfRequest = { captureId: randomUUID(), image: pdf, mimeType: 'application/pdf' };
  assert.equal((await post('capture', premium, { ...pdfRequest, image }, options))[0], 400);
  assert.equal((await post('capture', free, pdfRequest, options))[0], 403);
  assert.equal((await post('capture', premium, pdfRequest, options))[0], 200);
  const [, bothFormats] = await post('calls', admin, { target: uid.premium });
  assert.equal(bothFormats.account.totals.captures, 2);
  assert.equal(bothFormats.account.totals.calls, 4);
  assert.equal(bothFormats.rows.filter(row => row.format === 'pdf' && row.captureId === pdfRequest.captureId).length, 2);

  for (const collection of ['raytechSmartAdminUsers', 'raytechSmartAdminCalls', 'raytechSmartAdminCaptures', 'raytechSmartAdminTotals']) {
    const rows = (await db.collection(collection).get()).docs;
    const serialized = JSON.stringify(rows.map(row => row.data()));
    for (const sensitive of [image, pdf, key, legacyKey, 'fixture-sensitive', admin, premium]) assert.equal(serialized.includes(sensitive), false);
  }
  const direct = await fetch('http://127.0.0.1:8180/v1/projects/' + projectId +
    '/databases/(default)/documents/raytechSmartAdminCalls/' + history.rows[0].id, {
    headers: { Authorization: 'Bearer ' + premium }
  });
  assert.equal(direct.status, 403);

  clock = history.account.lastAccess + PRESENCE_MS;
  const [, after] = await post('users', admin);
  assert.equal(after.rows.find(row => row.uid === uid.premium).online, false);
  const separated = getFirestore(app, 'smart-admin-metrics-test');
  t.after(() => separated.terminate());
  const bounded = firestoreStore(separated, {
    FieldPath, FieldValue, profiles: db, limits: { presence: 1, admin: 1, capture: 1, simulation: 1 }
  });
  const boundedApi = createApi({ auth, store: bounded, provider, origin, emulator: true, now: Date.now, simulationProvider: mockProvider() });
  const boundedServer = createServer((req, res) => boundedApi(req, res, req.url));
  boundedServer.listen(0, '127.0.0.1');
  await once(boundedServer, 'listening');
  t.after(() => boundedServer.close());
  async function boundedPost(path, token, body = {}, headers = {}) {
    return fetch('http://127.0.0.1:' + boundedServer.address().port + '/api/smart-admin/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...headers },
      body: JSON.stringify(body)
    });
  }
  assert.equal((await boundedPost('presence', premium)).status, 200);
  assert.equal((await boundedPost('presence', premium)).status, 200);
  assert.equal((await boundedPost('presence', free)).status, 429);
  assert.equal((await boundedPost('overview', admin)).status, 200);
  assert.equal((await boundedPost('overview', admin)).status, 429);
  const isolatedCapture = { ...request, captureId: randomUUID() };
  assert.equal((await boundedPost('capture', premium, isolatedCapture, { 'X-Raytech-Gemini-Key': legacyKey })).status, 200);
  const providerAttempts = tries;
  assert.equal((await boundedPost('capture', premium, { ...request, captureId: randomUUID() }, options.headers)).status, 429);
  assert.equal(tries, providerAttempts);
  assert.equal((await bounded.overview()).totals.captures, 1);
  assert.equal((await store.overview()).totals.captures, 2);

  const simulation = { ...request, captureId: randomUUID() };
  assert.equal((await post('capture-simulated', admin, simulation))[0], 403);
  assert.equal((await boundedPost('capture-simulated', premium, simulation)).status, 403);
  const simulated = await boundedPost('capture-simulated', admin, simulation);
  assert.equal(simulated.status, 200);
  assert.equal((await simulated.json()).mock, true);
  assert.equal((await boundedPost('capture-simulated', admin, { ...simulation, captureId: randomUUID() })).status, 429);
  assert.equal(tries, providerAttempts);
  const recorded = await bounded.history(uid.admin, null, 10);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].captureId, simulation.captureId);
  assert.equal(recorded[0].model, 'gemini-simulado');
  assert.equal(recorded[0].cost.kind, 'unavailable');
  assert.equal(recorded[0].mock, true);

  await db.collection(rolePath).doc(uid.admin).update({ active: false });
  assert.equal((await post('overview', admin))[0], 403);
  await auth.updateUser(uid.premium, { disabled: true });
  assert.equal((await post('presence', premium))[0], 401);
});
