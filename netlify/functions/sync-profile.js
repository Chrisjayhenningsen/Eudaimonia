// Opt-in copy of a person's goals on their anonymous account, so every
// Eudaimonia surface (web app, blog widgets they've linked) uses one set of
// goals, and a check-in updates them everywhere.
//
//   put    { profile: { moveToward, moveAway, dailyHabits, productCategories } }
//   delete {}   – removes the copy (turning sync off, or erasing the device)
//
// Stored as users/{uid}.syncedProfile. Firestore rules already let a signed-in
// user read ONLY their own users doc, so widgets read it straight from
// Firestore (no function call per page view); only writes come through here,
// because users docs are never client-writable.
//
// Nothing else goes with it: no email, no site, no history.

const { db, FieldValue, json, preflight, uidFromRequest, checkRateLimit } = require('./_admin');

const FIELDS = ['moveToward', 'moveAway', 'dailyHabits', 'productCategories'];
const MAX_LEN = 4000;

exports.handler = async (event) => {
  const pre = preflight(event);
  if (pre) return pre;
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  const uid = await uidFromRequest(event);
  if (!uid) return json(401, { error: 'Sign in required' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Invalid body' }); }

  const rl = await checkRateLimit(`syncprofile:${uid}`, 60, 3600);
  if (!rl.allowed) return json(429, { error: 'rate_limited' });

  const ref = db.collection('users').doc(uid);
  try {
    if (body.action === 'put') {
      const p = body.profile || {};
      const clean = {};
      FIELDS.forEach((k) => { clean[k] = String(p[k] || '').slice(0, MAX_LEN); });
      if (clean.moveToward.trim().length < 3) return json(400, { error: 'EMPTY_GOALS' });
      clean.updatedAt = new Date().toISOString();
      await ref.set({ syncedProfile: clean }, { merge: true });
      return json(200, { ok: true, updatedAt: clean.updatedAt });
    }
    if (body.action === 'delete') {
      await ref.set({ syncedProfile: FieldValue.delete() }, { merge: true });
      return json(200, { ok: true });
    }
    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('sync-profile error:', err);
    return json(500, { error: 'Internal error' });
  }
};
