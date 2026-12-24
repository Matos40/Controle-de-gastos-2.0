import { accountPath, rolePath, emptyTotals, costDelta, operatorRole, timeMillis, QuotaReached } from './usage.mjs';

const usageUsers = 'raytechSmartAdminUsers';
const captures = 'raytechSmartAdminCaptures';
const calls = 'raytechSmartAdminCalls';

export function firestoreStore(db, { FieldPath, FieldValue, profiles = db, limits }) {
  const account = uid => profiles.collection(accountPath).doc(uid);
  const role = uid => profiles.collection(rolePath).doc(uid);
  const user = uid => db.collection(usageUsers).doc(uid);
  const global = db.collection('raytechSmartAdminTotals').doc('all');
  const capture = (uid, id) => db.collection(captures).doc(uid + '_' + id);
  const call = id => db.collection(calls).doc(id);
  const data = doc => doc.data() ?? null;
  function increment(tx, uid, delta) {
    if (!Object.keys(delta).length) return;
    const totals = Object.fromEntries(Object.entries(delta).map(([key, value]) => [key, FieldValue.increment(value)]));
    for (const ref of [user(uid), global]) tx.set(ref, { totals }, { merge: true });
  }

  async function identity(uid, reader = profiles) {
    const [profile, grant] = await reader.getAll(account(uid), role(uid));
    return { profile: data(profile), role: operatorRole(data(grant)) };
  }

  async function reserve(tx, kind, now) {
    if (!limits) return;
    const month = new Date(now).toISOString().slice(0, 7);
    const ref = db.collection('raytechSmartAdminAdmission').doc(month + '_' + kind);
    const used = data(await tx.get(ref))?.used ?? 0;
    if (!Number.isSafeInteger(used) || used < 0 || used >= limits[kind]) throw new QuotaReached();
    tx.set(ref, { used: used + 1 });
  }

  function mayCapture({ profile, role }, ownerOnly) {
    return profile?.blocked === false && (ownerOnly ? role === 'owner' : profile.plan === 'premium' || Boolean(role));
  }

  async function withIdentity(uid, action) {
    // A coleção de cadastro fica no projeto oficial. Uma transação só abrange um banco.
    const remote = profiles === db ? null : await identity(uid);
    return db.runTransaction(async tx => action(tx, remote ?? await identity(uid, tx)));
  }

  return {
    identity,
    async admitAdmin(now) {
      if (limits) await db.runTransaction(tx => reserve(tx, 'admin', now));
    },
    async presence(uid, now) {
      return withIdentity(uid, async (tx, { profile, role }) => {
        if (profile?.blocked !== false) return null;
        const ref = user(uid);
        const lastSeen = timeMillis(data(await tx.get(ref))?.lastSeen);
        if (lastSeen === null || now - lastSeen >= 45_000) {
          await reserve(tx, 'presence', now);
          tx.set(ref, { lastSeen: FieldValue.serverTimestamp() }, { merge: true });
        }
        return { role, plan: profile.plan, now };
      });
    },
    async startCapture(uid, id, now, mock, format, ownerOnly = false) {
      const ref = capture(uid, id);
      return withIdentity(uid, async (tx, accountInfo) => {
        if (!mayCapture(accountInfo, ownerOnly)) return 'forbidden';
        if ((await tx.get(ref)).exists) return 'duplicate';
        await reserve(tx, ownerOnly ? 'simulation' : 'capture', now);
        tx.create(ref, { uid, startedAt: now, status: 'started', mock, format });
        increment(tx, uid, { captures: 1 });
        return 'accepted';
      });
    },
    async endCapture(uid, id, status) {
      await capture(uid, id).update({ status });
    },
    async startCall({ id, uid, ...fields }, ownerOnly = false) {
      return withIdentity(uid, async (tx, accountInfo) => {
        if (!mayCapture(accountInfo, ownerOnly)) return false;
        tx.create(call(id), { uid, ...fields });
        increment(tx, uid, { calls: 1, unavailable: 1 });
        return true;
      });
    },
    async finishCall(uid, id, fields) {
      await db.runTransaction(async tx => {
        const ref = call(id);
        const attempt = data(await tx.get(ref));
        if (attempt?.status !== 'started' || attempt.uid !== uid) return;
        tx.update(ref, fields);
        increment(tx, uid, costDelta(fields.cost));
      });
    },
    async overview() {
      const [summary, count] = await Promise.all([global.get(), profiles.collection(accountPath).count().get()]);
      return { accounts: count.data().count, totals: { ...emptyTotals(), ...data(summary)?.totals } };
    },
    async users(after, limit) {
      let query = profiles.collection(accountPath).orderBy(FieldPath.documentId()).limit(limit);
      if (after) query = query.startAfter(after);
      const { docs } = await query.get();
      const summaries = docs.length ? await db.getAll(...docs.map(doc => user(doc.id))) : [];
      return docs.map((doc, index) => ({ uid: doc.id, profile: data(doc), summary: data(summaries[index]) }));
    },
    async user(uid) {
      const [profile, summary] = await Promise.all([account(uid).get(), user(uid).get()]);
      return profile.exists ? { uid, profile: data(profile), summary: data(summary) } : null;
    },
    async history(uid, after, limit) {
      let query = db.collection(calls);
      if (uid) query = query.where('uid', '==', uid);
      query = query.orderBy('startedAt', 'desc').orderBy(FieldPath.documentId(), 'desc').limit(limit);
      if (after) {
        const cursor = await call(after).get();
        if (!cursor.exists || (uid && data(cursor).uid !== uid)) return null;
        query = query.startAfter(cursor);
      }
      const { docs } = await query.get();
      return docs.map(doc => ({ id: doc.id, ...data(doc) }));
    }
  };
}
