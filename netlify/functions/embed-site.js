// Sites that host Eudaimonia picks (the blog embed). Signed in, one function
// with actions, like spend.js:
//   register { domain, email } – create (or return) this owner's site for a domain
//   list     {}                – the caller's sites with their figures
//   status   { siteId }        – one site's figures (owner only)
//   claim    { siteId }        – move whole earned tokens into the owner's balance
//
// The owner is the anonymous web-app account (same uid as /app on this
// origin), so claimed tokens land where the owner already spends them.
//
// Site ids are derived, not random: sha256(uid|domain), first 20 hex chars.
// Registering the same domain twice returns the same site, with no query and
// no duplicate. The id is public (it sits in the owner's snippet) and reveals
// nothing about the uid.
//
// Email: required, as for a first promotion, and handled the same way: only
// a one-way SHA-256 is stored (on the site and in emailHashes). If cash
// payouts are added later, that hash is what proves an address belongs to
// the site's owner.

const crypto = require('crypto');
const { db, FieldValue, json, preflight, uidFromRequest, checkRateLimit } = require('./_admin');
const E = require('./_embed');

function hashEmail(email) {
  return crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex');
}

function siteIdFor(uid, domain) {
  return crypto.createHash('sha256').update(uid + '|' + domain).digest('hex').slice(0, 20);
}

function view(id, s) {
  return {
    siteId: id,
    domain: s.domain,
    active: s.active !== false,
    shareMilli: Number.isInteger(s.shareMilli) ? s.shareMilli : E.DEFAULT_SHARE_MILLI,
    creditedClicks: s.creditedClicks || 0,
    earnedMilli: s.earnedMilli || 0,
    claimedMilli: s.claimedMilli || 0,
    paidOutMilli: s.paidOutMilli || 0,
    availableMilli: E.availableMilli(s),
    claimableTokens: E.claimableTokens(s),
    createdAt: s.createdAt || null,
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

exports.handler = async (event) => {
  const pre = preflight(event);
  if (pre) return pre;
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  const uid = await uidFromRequest(event);
  if (!uid) return json(401, { error: 'Sign in required' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Invalid body' }); }
  const action = body.action;

  try {
    if (action === 'register') {
      const domain = E.normaliseDomain(body.domain);
      if (!domain) return json(400, { error: 'INVALID_DOMAIN' });
      const email = String(body.email || '').trim();
      if (!EMAIL_RE.test(email) || email.length > 254) return json(400, { error: 'INVALID_EMAIL' });

      const id = siteIdFor(uid, domain);
      const ref = db.collection('sites').doc(id);
      const existing = await ref.get();
      if (existing.exists) return json(200, { ok: true, created: false, site: view(id, existing.data()) });

      const rl = await checkRateLimit(`siteregister:${uid}`, E.REGISTER_PER_UID_PER_DAY, 86400);
      if (!rl.allowed) return json(429, { error: 'rate_limited' });

      const now = new Date().toISOString();
      const emailHash = hashEmail(email);
      const site = {
        ownerUid: uid,
        domain,
        emailHash,
        active: true,
        shareMilli: E.DEFAULT_SHARE_MILLI,
        creditedClicks: 0,
        earnedMilli: 0,
        claimedMilli: 0,
        paidOutMilli: 0,
        createdAt: now,
      };
      const created = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) return snap.data(); // a double tap got there first
        tx.set(ref, site);
        tx.set(db.collection('emailHashes').doc(emailHash), { registered: true, createdAt: now }, { merge: true });
        return site;
      });
      return json(200, { ok: true, created: true, site: view(id, created) });
    }

    if (action === 'list') {
      const snap = await db.collection('sites').where('ownerUid', '==', uid).get();
      const sites = snap.docs.map((d) => view(d.id, d.data()));
      return json(200, { ok: true, sites });
    }

    const siteId = body.siteId;
    if (typeof siteId !== 'string' || !E.SITE_ID_RE.test(siteId)) return json(400, { error: 'INVALID_SITE' });
    const ref = db.collection('sites').doc(siteId);

    if (action === 'status') {
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerUid !== uid) return json(404, { error: 'SITE_NOT_FOUND' });
      return json(200, { ok: true, site: view(siteId, snap.data()) });
    }

    if (action === 'claim') {
      const userRef = db.collection('users').doc(uid);
      const out = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().ownerUid !== uid) throw new Error('SITE_NOT_FOUND');
        const userSnap = await tx.get(userRef);
        const s = snap.data();
        const whole = E.claimableTokens(s);
        if (whole < 1) throw new Error('NOTHING_TO_CLAIM');
        const bal = (userSnap.exists && userSnap.data().tokens) || 0;
        const now = new Date().toISOString();
        tx.update(ref, { claimedMilli: FieldValue.increment(whole * E.MILLI_PER_TOKEN), lastClaimAt: now });
        tx.set(userRef, { tokens: bal + whole, lastCreditReason: 'site-claim:' + siteId, updatedAt: now }, { merge: true });
        return {
          claimed: whole,
          balance: bal + whole,
          site: view(siteId, Object.assign({}, s, { claimedMilli: (s.claimedMilli || 0) + whole * E.MILLI_PER_TOKEN })),
        };
      });
      return json(200, Object.assign({ ok: true }, out));
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    if (err.message === 'SITE_NOT_FOUND') return json(404, { error: err.message });
    if (err.message === 'NOTHING_TO_CLAIM') return json(409, { error: err.message });
    console.error('embed-site error:', err);
    return json(500, { error: 'Internal error' });
  }
};
