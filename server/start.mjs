import { createServer } from 'node:http';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath, FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createApi } from './api.mjs';
import { firestoreStore } from './firestore-store.mjs';
import { geminiProvider, mockProvider, readTariffs } from './provider.mjs';

const projectId = process.env.SMART_ADMIN_PROJECT ?? 'demo-raytech-smart-admin-oficial';
const emulator = projectId === 'demo-raytech-smart-admin-oficial';
const official = projectId === 'raytech-cg-producao';
const projectAllowed = emulator || official || projectId === 'raytech-cg-homologacao';
const metricsProject = process.env.SMART_ADMIN_METRICS_PROJECT ?? projectId;
const metricsDatabase = process.env.SMART_ADMIN_METRICS_DATABASE ?? '(default)';
const enabled = !official || process.env.SMART_ADMIN_ENABLED === 'true';
const host = process.env.SMART_ADMIN_HOST ?? '127.0.0.1';
const port = Number(process.env.SMART_ADMIN_PORT ?? process.env.PORT ?? 4183);
const origin = process.env.SMART_ADMIN_ORIGIN ?? (emulator ? 'http://localhost:' + port : '');
const mode = process.env.SMART_ADMIN_PROVIDER ?? 'mock';
const parsedOrigin = URL.parse(origin);
const localOrigin = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);

if (!projectAllowed || !parsedOrigin || parsedOrigin.origin !== origin ||
    (!emulator && parsedOrigin.protocol !== 'https:') ||
    (official && (origin !== 'https://matos40.github.io' || metricsProject !== 'raytech-3d' ||
      metricsDatabase !== 'smart-admin-production-v1')) ||
    !['mock', 'gemini'].includes(mode)) {
  throw Error('Configuração do Smart Admin inválida');
}
if (emulator) {
  if (!['localhost', '127.0.0.1'].includes(host) || !localOrigin || mode !== 'mock' || metricsProject !== projectId) {
    throw Error('O emulador exige loopback e provedor simulado');
  }
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9189';
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';
} else if (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST) {
  throw Error('O projeto Firebase e os emuladores devem estar isolados');
}
const models = (process.env.SMART_ADMIN_GEMINI_MODELS ?? '').split(',').map(value => value.trim());
if (mode === 'gemini' && (models.length > 3 || new Set(models).size !== models.length ||
    !models.every(value => /^gemini-[a-z0-9.-]{1,75}$/.test(value)))) {
  throw Error('Configure de um a três modelos Gemini distintos');
}
const provider = mode === 'gemini'
  ? geminiProvider({ models, tariffs: readTariffs(process.env.SMART_ADMIN_GEMINI_TARIFFS) })
  : mockProvider();
const app = initializeApp({ projectId });
const metricsApp = metricsProject === projectId ? app : initializeApp({ projectId: metricsProject }, 'metrics');
const profiles = getFirestore(app);
const metrics = metricsDatabase === '(default)' ? getFirestore(metricsApp) : getFirestore(metricsApp, metricsDatabase);
const limits = official ? {
  presence: 30_000,
  capture: 150,
  simulation: 1,
  admin: 800
} : undefined;
const store = firestoreStore(metrics, { FieldPath, FieldValue, profiles, limits });
const simulationProvider = process.env.SMART_ADMIN_OWNER_SIMULATION === 'true' ? mockProvider() : null;
const api = createApi({ auth: getAuth(app), store, provider, origin, emulator, enabled, simulationProvider });
createServer({ requestTimeout: 30_000 }, (req, res) => {
  const path = URL.parse(req.url, 'http://localhost')?.pathname;
  if (path?.startsWith('/api/smart-admin/')) {
    void api(req, res, path);
  } else {
    res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
  }
}).listen(port, host, () => console.log('Smart Admin (' + mode + ') em ' + host + ':' + port));
