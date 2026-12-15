// Gift links: Chris sends a builder a one-time link worth some tokens.
//
// Admin actions (body.adminKey must equal the ADMIN_SECRET env var):
//   create { tokens, label?, note? } -> { id, code }   (the code is shown once)
//   list   {}                        -> { gifts: [...] } (never includes codes)
//   revoke { id }
// Recipient action (signed in, anonymous account is fine):
//   claim  { code } -> { tokens, note, balance, alreadyClaimed? }
//
// The link is /app/#/gift/<code>. The code is 22 random URL-safe characters
// (128 bits), so it can't be guessed, and it sits after the # so it never
// reaches a server log. Only a SHA-256 of it is stored (gifts/{hash}), so a
// leak of the database doesn't leak claimable links. Links never expire;
// revoke one instead. Claiming is once only, atomic with the token credit.

const crypto = require('crypto');
const { db, json, preflight, uidFromRequest, clientIp, checkRateLimit } = require('./_admin');

const CODE_RE = /^[A-Za-z0-9_-]{22}$/;
const ID_RE = /^[a-f0-9]{64}$/;
const MAX_TOKENS = 500;

function hashCode(code) { return crypto.createHash('sha256').update(code).digest('hex'); }

function adminOk(key) {
  const secret = process.env.ADMIN_SECRET || '';
  if (secret.length < 16 || typeof key !== 'string') return false;
  const a = crypto.createHash('sha256').update(key).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

function view(id, g) {
  return {
    id,
    hint: g.hint,               // last 4 characters, to tell links apart
    tokens: g.tokens,
    label: g.label || '',
    note: g.note || '',
    createdAt: g.createdAt,
    claimedAt: g.claimedAt || null,
    revokedAt: g.revokedAt || null,
  };
}

exports.handler = async (event) => {
  const pre = preflight(event);
  if (pre) return pre;
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Invalid body' }); }
  const action = body.action;

  try {
    // ── Recipient ───────────────────────────────────────────────────────
    if (action === 'claim') {
      const rl = await checkRateLimit(`giftclaim:${clientIp(event)}`, 20, 3600);
      if (!rl.allowed) return json(429, { error: 'rate_limited' });
      const uid = await uidFromRequest(event);
      if (!uid) return json(401, { error: 'Sign in required' });
      const code = String(body.code || '');
      if (!CODE_RE.test(code)) return json(404, { error: 'GIFT_NOT_FOUND' });

      const ref = db.collection('gifts').doc(hashCode(code));
      const userRef = db.collection('users').doc(uid);
      const out = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const userSnap = await tx.get(userRef);
        if (!snap.exists) throw new Error('GIFT_NOT_FOUND');
        const g = snap.data();
        const bal = (userSnap.exists && userSnap.data().tokens) || 0;
        if (g.revokedAt) throw new Error('GIFT_REVOKED');
        if (g.claimedBy) {
          // Re-opening your own link (reload, second tab) is fine; nothing new is credited.
          if (g.claimedBy === uid) return { tokens: g.tokens, note: g.note || '', balance: bal, alreadyClaimed: true };
          throw new Error('GIFT_CLAIMED');
        }
        const now = new Date().toISOString();
        tx.update(ref, { claimedBy: uid, claimedAt: now });
        tx.set(userRef, { tokens: bal + g.tokens, lastCreditReason: 'gift', updatedAt: now }, { merge: true });
        return { tokens: g.tokens, note: g.note || '', balance: bal + g.tokens };
      });
      return json(200, Object.assign({ ok: true }, out));
    }

    // ── Admin ───────────────────────────────────────────────────────────
    // ADMIN_SECRET should be long and random; guessing it isn't practical.
    if (!adminOk(body.adminKey)) return json(403, { error: 'NOT_ADMIN' });

    if (action === 'create') {
      const tokens = parseInt(body.tokens, 10);
      if (!(tokens >= 1 && tokens <= MAX_TOKENS)) return json(400, { error: 'INVALID_TOKENS' });
      const code = crypto.randomBytes(16).toString('base64url'); // 22 chars
      const id = hashCode(code);
      const gift = {
        tokens,
        label: String(body.label || '').slice(0, 80),
        note: String(body.note || '').slice(0, 400),
        hint: code.slice(-4),
        createdAt: new Date().toISOString(),
      };
      await db.collection('gifts').doc(id).set(gift);
      return json(200, { ok: true, code, gift: view(id, gift) });
    }

    if (action === 'list') {
      const snap = await db.collection('gifts').orderBy('createdAt', 'desc').limit(200).get();
      return json(200, { ok: true, gifts: snap.docs.map((d) => view(d.id, d.data())) });
    }

    if (action === 'revoke') {
      if (typeof body.id !== 'string' || !ID_RE.test(body.id)) return json(400, { error: 'INVALID_ID' });
      const ref = db.collection('gifts').doc(body.id);
      const g = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new Error('GIFT_NOT_FOUND');
        const d = snap.data();
        if (d.claimedBy) throw new Error('GIFT_CLAIMED');
        const upd = Object.assign({}, d, { revokedAt: d.revokedAt || new Date().toISOString() });
        tx.update(ref, { revokedAt: upd.revokedAt });
        return upd;
      });
      return json(200, { ok: true, gift: view(body.id, g) });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    if (err.message === 'GIFT_NOT_FOUND') return json(404, { error: err.message });
    if (err.message === 'GIFT_CLAIMED') return json(409, { error: err.message });
    if (err.message === 'GIFT_REVOKED') return json(410, { error: err.message });
    console.error('gifts error:', err);
    return json(500, { error: 'Internal error' });
  }
};
