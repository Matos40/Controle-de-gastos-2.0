import { accountPath, rolePath, emptyTotals, costDelta, operatorRole } from './usage.mjs';

const usageUsers = 'raytechSmartAdminUsers';
const captures = 'raytechSmartAdminCaptures';
const calls = 'raytechSmartAdminCalls';

export function firestoreStore(db, { FieldPath, FieldValue }) {
  const account = uid => db.collection(accountPath).doc(uid);
  const role = uid => db.collection(rolePath).doc(uid);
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

  async function ensureCanCapture(tx, uid) {
    const [profile, grant] = await tx.getAll(account(uid), role(uid));
    if (data(profile)?.blocked !== false) return false;
    return data(profile).plan === 'premium' || Boolean(operatorRole(data(grant)));
  }

  return {
    async identity(uid) {
      const [profile, grant] = await db.getAll(account(uid), role(uid));
      return { profile: data(profile), role: operatorRole(data(grant)) };
    },
    async presence(uid, now) {
      return db.runTransaction(async tx => {
        const [profile, grant] = await tx.getAll(account(uid), role(uid));
        if (data(profile)?.blocked !== false) return null;
        tx.set(user(uid), { lastSeen: FieldValue.serverTimestamp() }, { merge: true });
        return { role: operatorRole(data(grant)), plan: data(profile).plan, now };
      });
    },
    async startCapture(uid, id, now, mock, format) {
      const ref = capture(uid, id);
      return db.runTransaction(async tx => {
        if (!await ensureCanCapture(tx, uid)) return 'forbidden';
        if ((await tx.get(ref)).exists) return 'duplicate';
        tx.create(ref, { uid, startedAt: now, status: 'started', mock, format });
        increment(tx, uid, { captures: 1 });
        return 'accepted';
      });
    },
    async endCapture(uid, id, status) {
      await capture(uid, id).update({ status });
    },
    async startCall({ id, uid, ...fields }) {
      return db.runTransaction(async tx => {
        if (!await ensureCanCapture(tx, uid)) return false;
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
      const [summary, count] = await Promise.all([global.get(), db.collection(accountPath).count().get()]);
      return { accounts: count.data().count, totals: { ...emptyTotals(), ...data(summary)?.totals } };
    },
    async users(after, limit) {
      let query = db.collection(accountPath).orderBy(FieldPath.documentId()).limit(limit);
      if (after) query = query.startAfter(after);
      const { docs } = await query.get();
      const summaries = docs.length ? await db.getAll(...docs.map(doc => user(doc.id))) : [];
      return docs.map((doc, index) => ({ uid: doc.id, profile: data(doc), summary: data(summaries[index]) }));
    },
    async user(uid) {
      const [profile, summary] = await db.getAll(account(uid), user(uid));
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
