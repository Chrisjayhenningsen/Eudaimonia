// Read-only access for Chris's scheduled Claude routines (outreach + backup).
//
// Every request is a GET with the header
//   Authorization: Bearer <READ_SECRET>
// and one of these actions:
//   ?action=status
//       -> { gifts: [...] } each gift link with whether it was claimed and,
//          if so, the picks (promotions) its claimer has posted since.
//          Never returns codes or account ids.
//   ?action=collections
//       -> { collections: ['aggregations', 'config', ...] } top-level names
//   ?action=dump&collection=<name>[&after=<docId>]
//       -> { docs: [{ id, data }], next } up to PAGE docs ordered by id.
//          Call again with after=<next> until next is null.
//
// It changes nothing in the database; the only write is the shared rate-limit
// counter after a wrong secret (20 tries an hour per IP). READ_SECRET is separate from
// ADMIN_SECRET on purpose: it can read, but it can't make gift links or revoke
// them. It must be 32+ characters; if it's unset or short, every request is
// refused. The secret travels in a header (not the URL), so it stays out of
// Netlify's request logs.

const crypto = require('crypto');
const { admin, db, clientIp, checkRateLimit } = require('./_admin');

const PAGE = 300;
const NAME_RE = /^[A-Za-z0-9_-]{1,100}$/;
// Short-lived rate-limit counters; not worth backing up.
const SKIP_IN_LIST = new Set(['rateLimits']);

function respond(statusCode, obj) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(obj),
  };
}

function secretOk(event) {
  const secret = process.env.READ_SECRET || '';
  if (secret.length < 32) return false;
  const h = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  if (!h.startsWith('Bearer ')) return false;
  const a = crypto.createHash('sha256').update(h.slice(7)).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

// Turns Firestore values into plain JSON, keeping their type where JSON has
// none, so a backup can be restored faithfully later.
function encode(v) {
  const F = admin.firestore;
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.map(encode);
  if (typeof v !== 'object') return v;
  if (v instanceof F.Timestamp) return { __type: 'timestamp', value: v.toDate().toISOString() };
  if (v instanceof F.GeoPoint) return { __type: 'geopoint', latitude: v.latitude, longitude: v.longitude };
  if (v instanceof F.DocumentReference) return { __type: 'ref', path: v.path };
  if (v instanceof Uint8Array) return { __type: 'bytes', base64: Buffer.from(v).toString('base64') };
  if (v instanceof Date) return { __type: 'timestamp', value: v.toISOString() };
  const out = {};
  Object.keys(v).forEach((k) => { out[k] = encode(v[k]); });
  return out;
}

async function status() {
  const [giftSnap, promoSnap] = await Promise.all([
    db.collection('gifts').orderBy('createdAt', 'desc').limit(1000).get(),
    db.collection('promotions').get(),
  ]);
  const picksBy = {};
  promoSnap.docs.forEach((d) => {
    const p = d.data();
    if (!p.userId) return;
    (picksBy[p.userId] = picksBy[p.userId] || []).push({
      id: d.id,
      url: p.url || '',
      title: p.title || '',
      timestamp: p.timestamp || null,
      budget: p.budget || 0,
      clicks: p.clicks || 0,
    });
  });
  const gifts = giftSnap.docs.map((d) => {
    const g = d.data();
    return {
      id: d.id,
      hint: g.hint,
      label: g.label || '',
      tokens: g.tokens,
      createdAt: g.createdAt,
      claimedAt: g.claimedAt || null,
      revokedAt: g.revokedAt || null,
      picks: g.claimedBy ? (picksBy[g.claimedBy] || []) : [],
    };
  });
  return { ok: true, readAt: new Date().toISOString(), gifts };
}

async function collections() {
  const cols = await db.listCollections();
  return { ok: true, collections: cols.map((c) => c.id).filter((id) => !SKIP_IN_LIST.has(id)).sort() };
}

async function dump(name, after) {
  let q = db.collection(name).orderBy(admin.firestore.FieldPath.documentId()).limit(PAGE);
  if (after) q = q.startAfter(after);
  const snap = await q.get();
  const docs = snap.docs.map((d) => ({ id: d.id, data: encode(d.data()) }));
  return { ok: true, collection: name, docs, next: docs.length === PAGE ? docs[docs.length - 1].id : null };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return respond(405, { error: 'Method not allowed' });

  if (!secretOk(event)) {
    const rl = await checkRateLimit(`adminread-fail:${clientIp(event)}`, 20, 3600);
    return respond(rl.allowed ? 403 : 429, { error: rl.allowed ? 'NOT_ALLOWED' : 'rate_limited' });
  }

  const qs = event.queryStringParameters || {};
  try {
    if (qs.action === 'status') return respond(200, await status());
    if (qs.action === 'collections') return respond(200, await collections());
    if (qs.action === 'dump') {
      if (!NAME_RE.test(qs.collection || '')) return respond(400, { error: 'INVALID_COLLECTION' });
      const after = typeof qs.after === 'string' && qs.after.length ? qs.after.slice(0, 1500) : null;
      return respond(200, await dump(qs.collection, after));
    }
    return respond(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-read error:', err);
    return respond(500, { error: 'Internal error' });
  }
};
