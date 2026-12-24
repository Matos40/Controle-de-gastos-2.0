export class QuotaReached extends Error {}

export const PRESENCE_MS = 150_000;
export const PAGE_SIZE = 25;
export const accountPath = 'raytechAccountsV334';
export const rolePath = 'raytechAdminRolesV334';

export function operatorRole(record) {
  return record?.active === true && ['owner', 'admin'].includes(record.role) ? record.role : null;
}

export function emptyTotals() {
  return { captures: 0, calls: 0, confirmed: 0, confirmedNano: 0, estimated: 0, estimatedNano: 0, unavailable: 0 };
}

export const unavailable = Object.freeze({ kind: 'unavailable', usdNano: null });

const count = value => Number.isSafeInteger(value) && value >= 0;
export function normalizeUsage(data) {
  if (!count(data?.promptTokenCount)) return null;
  const input = data.promptTokenCount;
  const cached = data.cachedContentTokenCount ?? 0;
  const output = (data.candidatesTokenCount ?? 0) + (data.thoughtsTokenCount ?? 0);
  if (!count(cached) || cached > input ||
      !count(data.candidatesTokenCount ?? 0) || !count(data.thoughtsTokenCount ?? 0) ||
      !count(output) || data.totalTokenCount !== input + output) return null;
  return { input, cached, output };
}

export function estimateCost(usage, tariff) {
  if (!usage || !tariff) return unavailable;
  const nano = Math.round(
    (usage.input - usage.cached) * tariff.input +
    usage.cached * tariff.cached +
    usage.output * tariff.output
  );
  return count(nano) ? { kind: 'estimated', usdNano: nano, tariff: tariff.id } : unavailable;
}

export function costDelta(cost) {
  if (cost.kind === 'unavailable') return {};
  return { unavailable: -1, [cost.kind]: 1, [cost.kind + 'Nano']: cost.usdNano };
}

export function timeMillis(value) {
  return typeof value?.toMillis === 'function' ? value.toMillis() : Number.isSafeInteger(value) ? value : null;
}

export function publicAccount(uid, profile, summary, now) {
  const lastSeen = timeMillis(summary?.lastSeen);
  const lastAccess = timeMillis(profile.lastAccess);
  const status = profile.blocked === false ? 'active' : profile.blocked === true ? 'blocked' : 'unknown';
  return {
    uid,
    name: typeof profile.name === 'string' ? profile.name : '',
    email: typeof profile.email === 'string' ? profile.email : '',
    plan: ['free', 'premium'].includes(profile.plan) ? profile.plan : null,
    status,
    online: status === 'active' && lastSeen !== null && lastSeen + PRESENCE_MS > now,
    lastAccess: lastSeen === null ? lastAccess : Math.max(lastSeen, lastAccess ?? 0),
    totals: { ...emptyTotals(), ...summary?.totals }
  };
}
