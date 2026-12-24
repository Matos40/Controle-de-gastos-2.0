import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createApi } from '../../server/api.mjs';
import { firestoreStore } from '../../server/firestore-store.mjs';
import { mockProvider } from '../../server/provider.mjs';
import { accountPath, rolePath } from '../../server/usage.mjs';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const { initializeApp, deleteApp } = requireServer('firebase-admin/app');
const { getAuth } = requireServer('firebase-admin/auth');
const { FieldPath, FieldValue, getFirestore } = requireServer('firebase-admin/firestore');
const root = new URL('../../', import.meta.url);
const origin = 'https://matos40.github.io';
const base = origin + '/Controle-de-gastos-2.0/';

function samplePdf() {
  const contents = 'BT /F1 16 Tf 45 300 Td (Extrato ficticio - 12,34) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 390] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + contents.length + ' >>\nstream\n' + contents + 'endstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let doc = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = doc.length;
    doc += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = doc.length;
  return Buffer.from(doc + 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}

test('leitor oficial aceita PNG e PDF e Smart Admin mostra duas tentativas da IA simulada', async t => {
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9189';
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';
  const app = initializeApp({ projectId: 'demo-raytech-smart-admin-oficial' });
  const auth = getAuth(app);
  const db = getFirestore(app);
  t.after(async () => { await db.terminate(); await deleteApp(app); });
  const fixtures = {};
  for (const [uid, plan, role] of [['premium-browser', 'premium', null], ['admin-browser', 'free', 'owner']]) {
    const email = uid + '@example.test';
    const password = 'raytech-simulacao';
    await auth.createUser({ uid, email, password, emailVerified: true });
    await db.collection(accountPath).doc(uid).set({ uid, email, name: uid, plan, blocked: false });
    if (role) await db.collection(rolePath).doc(uid).set({ active: true, role });
    const response = await fetch('http://127.0.0.1:9189/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    assert.equal(response.status, 200);
    fixtures[uid] = { uid, email, plan, role, token: (await response.json()).idToken };
  }
  const store = firestoreStore(db, { FieldPath, FieldValue });
  const api = createApi({ auth, store, provider: mockProvider(), simulationProvider: mockProvider(), origin, emulator: true });
  const server = createServer((req, res) => void api(req, res, req.url));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const loopback = 'http://127.0.0.1:' + server.address().port;

  const browser = await chromium.launch({ executablePath: process.env.RAYTECH_BROWSER_PATH });
  t.after(() => browser.close());
  let external = 0;
  let simulations = 0;
  async function openWorkspace(fixture) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    const facade = `import {createSmartAdminTelemetry} from './smartAdminTelemetryClient.mjs';
      const fixture = ${JSON.stringify(fixture)};
      const session = { uid: fixture.uid, email: fixture.email, getIdToken: async () => fixture.token };
      export async function openSmartLoginAuth() {
        return { currentUid: () => fixture.uid, profile: async () => fixture.plan, role: async () => fixture.role,
          access: async () => null, watchAccount: () => () => {}, watchRole: () => () => {},
          onSession: fn => queueMicrotask(() => fn(session)), signOut: async () => {},
          telemetry: uid => createSmartAdminTelemetry({origin: location.origin, uid, getSession: () => session}),
          admin: () => ({role: async () => fixture.role, list: async () => [{uid:'premium-browser', plan:'premium', blocked:false}],
            audit: async () => [], monitorPage: async () => ({disabled:true})}) };
      }`;
    await context.route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith(origin + '/api/smart-admin/')) {
        if (url.endsWith('/capture-simulated')) {
          assert.equal(route.request().headers()['x-raytech-gemini-key'], undefined);
          simulations++;
        }
        const response = await route.fetch({ url: loopback + new URL(url).pathname, maxRedirects: 0 });
        return route.fulfill({ response });
      }
      if (url.startsWith(base)) {
        const file = new URL(url).pathname.slice(new URL(base).pathname.length) || 'index.html';
        if (file === 'js/productionV2/smartLoginOfficialAuth.mjs') return route.fulfill({ contentType: 'text/javascript', body: facade });
        if (file === 'js/productionV2/firebaseAdapter.mjs') return route.fulfill({ contentType: 'text/javascript', body: 'export async function openProductionCloud(){throw Error("fixture");}' });
        const type = { html: 'text/html', css: 'text/css', json: 'application/json', png: 'image/png',
          svg: 'image/svg+xml', woff2: 'font/woff2' }[file.split('.').at(-1)] ?? 'text/javascript';
        const buffer = await readFile(new URL(file, root)).catch(() => null);
        return buffer ? route.fulfill({ contentType: type, body: buffer }) : route.fulfill({ status: 404 });
      }
      if (url.includes('generativelanguage.googleapis.com')) external++;
      return route.abort();
    });
    await context.addInitScript(() => localStorage.setItem('controle_gastos_onboarding_v1', '{"completed":true}'));
    const page = await context.newPage();
    await page.goto(base);
    await page.locator('#smartAccountApp').waitFor({ state: 'visible' });
    return page;
  }

  const premium = await openWorkspace(fixtures['premium-browser']);
  const database = () => premium.evaluate(() => JSON.stringify(appDb));
  const previous = await database();
  for (const { name, mimeType, buffer, label } of [
    { name: 'ficticio.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'), label: 'imagem' },
    { name: 'ficticio.pdf', mimeType: 'application/pdf', buffer: samplePdf(), label: 'PDF' }
  ]) {
    await premium.evaluate(() => openOcrModal());
    await premium.locator('#invoiceFileInput').setInputFiles({ name, mimeType, buffer });
    await premium.locator('#ocrProcessBtn').click();
    const review = premium.locator('#geminiReviewOverlay');
    await review.getByText('Simulação de IA com lançamentos fictícios para conferência.').waitFor();
    assert.equal(await review.getByRole('button', { name: 'Importar selecionados' }).count(), 0);
    assert.equal(await review.locator('input[type="text"]').first().inputValue(), 'Lançamento fictício (' + label + ')');
    await review.getByRole('button', { name: 'Cancelar' }).click();
    await premium.evaluate(() => closeOcrModal());
  }
  assert.equal(await database(), previous);
  assert.equal(await premium.locator('#smartAdminOpen').isHidden(), true);

  const operator = await openWorkspace(fixtures['admin-browser']);
  await operator.locator('.v345-profile summary').click();
  await operator.locator('#smartAdminOpen').click();
  const admin = operator.locator('#smartAdminHost');
  await admin.getByText('Presença e capturas', { exact: true }).click();
  await admin.getByRole('heading', { name: 'Capturas solicitadas' }).waitFor();
  assert.equal(await admin.locator('.smart-admin-telemetry .admin-stat').filter({ hasText: 'Capturas solicitadas' }).locator('strong').textContent(), '2');
  await admin.getByRole('button', { name: 'Chamadas registradas' }).click();
  await admin.getByRole('cell', { name: 'PDF', exact: true }).waitFor();
  const rows = await admin.locator('.smart-admin-telemetry tbody tr').allTextContents();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.includes('premium-browser') && row.includes('Simulação') && row.includes('Indisponível')));
  assert.equal(await admin.getByRole('cell', { name: 'Imagem', exact: true }).count(), 1);
  await admin.getByRole('button', { name: 'Visão geral', exact: true }).click();
  await admin.getByRole('button', { name: 'Simular captura de teste', exact: true }).click();
  await operator.getByText('Simulação de teste. Nenhum arquivo será enviado ao Gemini.').waitFor();
  await operator.locator('#invoiceFileInput').setInputFiles({
    name: 'extrato-ficticio.pdf', mimeType: 'application/pdf', buffer: samplePdf()
  });
  await operator.getByRole('button', { name: 'Simular extração', exact: true }).click();
  const review = operator.locator('#geminiReviewOverlay');
  await review.getByText('Simulação de IA com lançamentos fictícios para conferência.').waitFor();
  assert.equal(await review.getByRole('button', { name: 'Importar selecionados' }).count(), 0);
  await review.getByRole('button', { name: 'Cancelar' }).click();
  await operator.evaluate(() => closeOcrModal());
  assert.equal(simulations, 1);
  const ownerCalls = await store.history('admin-browser', null, 10);
  assert.equal(ownerCalls.length, 1);
  assert.equal(ownerCalls[0].format, 'pdf');
  assert.equal(ownerCalls[0].mock, true);
  assert.equal(ownerCalls[0].status, 'succeeded');
  assert.equal(ownerCalls[0].cost.kind, 'unavailable');
  await operator.evaluate(() => {
    window.raytechStorage.setItem('gemini_user_api_key', 'original-fixture-key');
    openApiKeyModal();
  });
  const configured = operator.locator('#apiKeyModal');
  await configured.getByText('Chave para uma única captura', { exact: true }).click();
  const tempKey = configured.getByLabel('Chave temporária do Gemini', { exact: true });
  assert.equal(await tempKey.inputValue(), '');
  await tempKey.fill('AQ.temporary-fixture-key');
  await configured.getByRole('button', { name: 'Usar nesta captura', exact: true }).click();
  await operator.getByText('Chave temporária para uma única captura.', { exact: true }).waitFor();
  await operator.locator('#invoiceFileInput').setInputFiles({
    name: 'ficticio-uma-captura.pdf', mimeType: 'application/pdf', buffer: samplePdf()
  });
  await operator.getByRole('button', { name: 'Extrair com chave temporária', exact: true }).click();
  await review.getByText('Simulação de IA com lançamentos fictícios para conferência.').waitFor();
  await review.getByRole('button', { name: 'Cancelar' }).click();
  await operator.evaluate(() => closeOcrModal());
  assert.equal(await operator.evaluate(() => window.raytechStorage.getItem('gemini_user_api_key')), 'original-fixture-key');
  const allOwnerCalls = await store.history('admin-browser', null, 10);
  assert.equal(allOwnerCalls.length, 2);
  assert.equal(external, 0);

});
