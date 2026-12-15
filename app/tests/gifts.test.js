// Run: node app/tests/gifts.test.js   (no dependencies)
// Gift links against an in-memory stand-in for Firestore (same as embed.test.js).
const assert = require('assert');
const path = require('path');
const FN = path.join(__dirname, '../../netlify/functions');
process.env.ADMIN_SECRET = 'a-long-test-admin-secret';

// ── In-memory Firestore stand-in ──────────────────────────────────────────
const store = {};           // 'col/id' -> data
let autoId = 0;
const INC = Symbol('inc');
const FieldValue = { increment: (n) => ({ [INC]: n }) };
function apply(base, patch) {
  const out = Object.assign({}, base);
  Object.keys(patch).forEach((k) => {
    const v = patch[k];
    out[k] = (v && v[INC] !== undefined) ? (out[k] || 0) + v[INC] : v;
  });
  return out;
}
function docRef(col, id) {
  const key = col + '/' + id;
  return {
    id, key,
    async get() { return snap(id, store[key]); },
    async set(d, o) { store[key] = (o && o.merge) ? apply(store[key] || {}, d) : apply({}, d); },
    async update(d) { if (!store[key]) throw new Error('NOT_FOUND'); store[key] = apply(store[key], d); },
  };
}
function snap(id, data) { return { id, exists: !!data, data: () => (data ? Object.assign({}, data) : undefined) }; }
const db = {
  collection(col) {
    return {
      doc(id) { return docRef(col, id || ('auto' + (++autoId))); },
      orderBy(field, dir) {
        const q = { _lim: 1000, limit(n) { q._lim = n; return q; }, async get() {
          const docs = Object.keys(store).filter((k) => k.startsWith(col + '/'))
            .map((k) => snap(k.slice(col.length + 1), store[k]))
            .sort((a, b) => (dir === 'desc' ? -1 : 1) * String(a.data()[field]).localeCompare(String(b.data()[field])))
            .slice(0, q._lim);
          return { docs };
        } };
        return q;
      },
      where(field, op, val) {
        return {
          async get() {
            const docs = Object.keys(store).filter((k) => k.startsWith(col + '/') && store[k][field] === val)
              .map((k) => snap(k.slice(col.length + 1), store[k]));
            return { docs };
          },
        };
      },
    };
  },
  async runTransaction(fn) {
    // Sequential stand-in: buffer writes, enforce reads-before-writes like Firestore.
    const writes = [];
    let wrote = false;
    const tx = {
      async get(ref) { if (wrote) throw new Error('read after write in transaction'); return ref.get(); },
      set(ref, d, o) { wrote = true; writes.push(() => ref.set(d, o)); },
      update(ref, d) { wrote = true; writes.push(() => ref.update(d)); },
    };
    const out = await fn(tx);
    for (const w of writes) await w();
    return out;
  },
};
const limits = {};
const fakeAdmin = {
  db, FieldValue,
  json: (statusCode, obj) => ({ statusCode, body: JSON.stringify(obj) }),
  preflight: (e) => (e.httpMethod === 'OPTIONS' ? { statusCode: 204 } : null),
  uidFromRequest: async (e) => ((e.headers.authorization || '').replace('Bearer ', '') || null),
  clientIp: (e) => e.headers['x-ip'] || 'unknown',
  checkRateLimit: async (bucket, limit) => {
    limits[bucket] = (limits[bucket] || 0) + 1;
    return { allowed: limits[bucket] <= limit };
  },
};
require.cache[path.join(FN, '_admin.js')] = { id: path.join(FN, '_admin.js'), filename: path.join(FN, '_admin.js'), loaded: true, exports: fakeAdmin };


const gifts = require(path.join(FN, 'gifts.js')).handler;
const call = async (body, headers) => {
  const r = await gifts({ httpMethod: 'POST', headers: headers || {}, body: JSON.stringify(body) });
  return { status: r.statusCode, data: JSON.parse(r.body) };
};
const admin = (body) => call(Object.assign({ adminKey: 'a-long-test-admin-secret' }, body));
const as = (uid) => ({ authorization: 'Bearer ' + uid, 'x-ip': uid });

(async () => {
  // Admin key required
  assert.strictEqual((await call({ action: 'create', tokens: 20 })).status, 403);
  assert.strictEqual((await call({ action: 'list', adminKey: 'wrong' })).status, 403);
  assert.strictEqual((await admin({ action: 'create', tokens: 0 })).data.error, 'INVALID_TOKENS');
  assert.strictEqual((await admin({ action: 'create', tokens: 501 })).data.error, 'INVALID_TOKENS');

  // Create: code shown once, only its hash stored
  const c = await admin({ action: 'create', tokens: 20, label: 'Sam', note: 'From Chris' });
  assert.strictEqual(c.status, 200);
  const code = c.data.code;
  assert.ok(/^[A-Za-z0-9_-]{22}$/.test(code));
  assert.ok(!JSON.stringify(store).includes(code), 'code never stored');
  const list = await admin({ action: 'list' });
  assert.strictEqual(list.data.gifts.length, 1);
  assert.ok(!JSON.stringify(list.data).includes(code), 'list never returns codes');
  assert.strictEqual(list.data.gifts[0].hint, code.slice(-4));

  // Claim: signed in, once, credits tokens
  assert.strictEqual((await call({ action: 'claim', code })).status, 401);
  assert.strictEqual((await call({ action: 'claim', code: 'x'.repeat(22) }, as('sam'))).data.error, 'GIFT_NOT_FOUND');
  assert.strictEqual((await call({ action: 'claim', code: 'short' }, as('sam'))).data.error, 'GIFT_NOT_FOUND');
  store['users/sam'] = { tokens: 2 };
  const cl = await call({ action: 'claim', code }, as('sam'));
  assert.strictEqual(cl.status, 200);
  assert.strictEqual(cl.data.tokens, 20);
  assert.strictEqual(cl.data.balance, 22);
  assert.strictEqual(cl.data.note, 'From Chris');
  assert.strictEqual(store['users/sam'].tokens, 22);
  const again = await call({ action: 'claim', code }, as('sam'));
  assert.strictEqual(again.data.alreadyClaimed, true);
  assert.strictEqual(store['users/sam'].tokens, 22, 'reopening credits nothing');
  assert.strictEqual((await call({ action: 'claim', code }, as('other'))).data.error, 'GIFT_CLAIMED');
  assert.strictEqual((await admin({ action: 'revoke', id: list.data.gifts[0].id })).data.error, 'GIFT_CLAIMED');

  // Revoke an unclaimed link
  const c2 = await admin({ action: 'create', tokens: 5 });
  const id2 = (await admin({ action: 'list' })).data.gifts.find((g) => g.hint === c2.data.code.slice(-4)).id;
  assert.ok((await admin({ action: 'revoke', id: id2 })).data.gift.revokedAt);
  assert.strictEqual((await call({ action: 'claim', code: c2.data.code }, as('newbie'))).data.error, 'GIFT_REVOKED');
  assert.strictEqual(store['users/newbie'], undefined);

  // No admin secret configured -> admin actions refused outright
  process.env.ADMIN_SECRET = '';
  assert.strictEqual((await call({ action: 'list', adminKey: '' })).status, 403);

  console.log('gift tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
