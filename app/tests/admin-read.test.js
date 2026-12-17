// Run: node app/tests/admin-read.test.js   (no dependencies)
// Read-only routine access against an in-memory stand-in for Firestore.
const assert = require('assert');
const path = require('path');
const FN = path.join(__dirname, '../../netlify/functions');
const SECRET = 'r'.repeat(40);
process.env.READ_SECRET = SECRET;

// ── In-memory Firestore stand-in (read side only) ─────────────────────────
class Timestamp { constructor(d) { this._d = d; } toDate() { return this._d; } }
class GeoPoint { constructor(la, lo) { this.latitude = la; this.longitude = lo; } }
class DocumentReference { constructor(p) { this.path = p; } }
const DOC_ID = Symbol('docId');
const store = {};           // 'col/id' -> data
let writes = 0;
function snap(id, data) { return { id, exists: !!data, data: () => (data ? Object.assign({}, data) : undefined) }; }
function idsIn(col) { return Object.keys(store).filter((k) => k.startsWith(col + '/')).map((k) => k.slice(col.length + 1)); }
function query(col, opts) {
  const q = {
    orderBy(field, dir) { return query(col, Object.assign({}, opts, { field, dir })); },
    limit(n) { return query(col, Object.assign({}, opts, { lim: n })); },
    startAfter(id) { return query(col, Object.assign({}, opts, { after: id })); },
    async get() {
      let ids = idsIn(col);
      const f = opts.field;
      if (f === DOC_ID) ids.sort();
      else if (f) ids.sort((a, b) => (opts.dir === 'desc' ? -1 : 1) * String(store[col + '/' + a][f]).localeCompare(String(store[col + '/' + b][f])));
      if (opts.after) ids = ids.filter((id) => id > opts.after);
      if (opts.lim) ids = ids.slice(0, opts.lim);
      return { docs: ids.map((id) => snap(id, store[col + '/' + id])) };
    },
  };
  return q;
}
const db = {
  collection(col) {
    const q = query(col, {});
    q.doc = () => ({ set() { writes++; }, update() { writes++; } });
    return q;
  },
  async listCollections() {
    const names = [...new Set(Object.keys(store).map((k) => k.split('/')[0]))];
    return names.map((id) => ({ id }));
  },
};
const limits = {};
const fakeAdmin = {
  admin: { firestore: { Timestamp, GeoPoint, DocumentReference, FieldPath: { documentId: () => DOC_ID } } },
  db,
  clientIp: (e) => e.headers['x-ip'] || 'unknown',
  checkRateLimit: async (bucket, limit) => {
    limits[bucket] = (limits[bucket] || 0) + 1;
    return { allowed: limits[bucket] <= limit };
  },
};
require.cache[path.join(FN, '_admin.js')] = { id: path.join(FN, '_admin.js'), filename: path.join(FN, '_admin.js'), loaded: true, exports: fakeAdmin };

const read = require(path.join(FN, 'admin-read.js')).handler;
const call = async (qs, headers, method) => {
  const r = await read({ httpMethod: method || 'GET', headers: headers || {}, queryStringParameters: qs });
  return { status: r.statusCode, headers: r.headers, data: JSON.parse(r.body) };
};
const auth = { authorization: 'Bearer ' + SECRET };

(async () => {
  // Data: two gifts (one claimed by sam, who posted a pick), promotions, a user.
  store['gifts/h1'] = { hint: 'AbCd', label: 'Sam / samsapp.com', tokens: 20, createdAt: '2026-12-10T00:00:00Z', claimedBy: 'sam', claimedAt: '2026-12-11T00:00:00Z' };
  store['gifts/h2'] = { hint: 'EfGh', label: 'Kim', tokens: 20, createdAt: '2026-12-12T00:00:00Z' };
  store['promotions/p1'] = { userId: 'sam', url: 'https://samsapp.com', title: 'Sam', timestamp: '2026-12-12T00:00:00Z', budget: 10, clicks: 2 };
  store['promotions/p2'] = { userId: 'someone', url: 'https://other.example', title: 'Other' };
  store['users/sam'] = { tokens: 22, when: new Timestamp(new Date('2026-12-11T00:00:00Z')), at: new GeoPoint(1, 2), ref: new DocumentReference('users/kim'), nested: { list: [1, { b: true }] } };
  store['rateLimits/x_1'] = { count: 1 };

  // Refused without the right secret, and without a secret configured
  assert.strictEqual((await call({ action: 'status' })).status, 403);
  assert.strictEqual((await call({ action: 'status' }, { authorization: 'Bearer wrong' })).status, 403);
  assert.strictEqual((await call({ action: 'status' }, auth, 'POST')).status, 405);
  process.env.READ_SECRET = 'too-short';
  assert.strictEqual((await call({ action: 'status' }, { authorization: 'Bearer too-short' })).status, 403);
  process.env.READ_SECRET = SECRET;
  for (let i = 0; i < 25; i++) await call({ action: 'status' }, { 'x-ip': 'guesser' });
  assert.strictEqual((await call({ action: 'status' }, { 'x-ip': 'guesser' })).status, 429);

  // Status: claim state and the claimer's picks, never account ids
  const s = await call({ action: 'status' }, auth);
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.headers['Cache-Control'], 'no-store');
  assert.deepStrictEqual(s.data.gifts.map((g) => g.hint), ['EfGh', 'AbCd'], 'newest first');
  const sam = s.data.gifts[1];
  assert.strictEqual(sam.claimedAt, '2026-12-11T00:00:00Z');
  assert.strictEqual(sam.picks.length, 1);
  assert.strictEqual(sam.picks[0].url, 'https://samsapp.com');
  assert.strictEqual(s.data.gifts[0].claimedAt, null);
  assert.deepStrictEqual(s.data.gifts[0].picks, []);
  assert.ok(!JSON.stringify(s.data).includes('"sam"') && !JSON.stringify(s.data).includes('claimedBy'), 'no uids');

  // Collections: top-level names, rate-limit counters left out
  const c = await call({ action: 'collections' }, auth);
  assert.deepStrictEqual(c.data.collections, ['gifts', 'promotions', 'users']);

  // Dump: typed values survive, paging works
  const u = await call({ action: 'dump', collection: 'users' }, auth);
  const d = u.data.docs[0].data;
  assert.deepStrictEqual(d.when, { __type: 'timestamp', value: '2026-12-11T00:00:00.000Z' });
  assert.deepStrictEqual(d.at, { __type: 'geopoint', latitude: 1, longitude: 2 });
  assert.deepStrictEqual(d.ref, { __type: 'ref', path: 'users/kim' });
  assert.deepStrictEqual(d.nested, { list: [1, { b: true }] });
  assert.strictEqual(u.data.next, null);
  for (let i = 0; i < 305; i++) store['config/c' + String(i).padStart(3, '0')] = { i };
  const p1 = await call({ action: 'dump', collection: 'config' }, auth);
  assert.strictEqual(p1.data.docs.length, 300);
  const p2 = await call({ action: 'dump', collection: 'config', after: p1.data.next }, auth);
  assert.strictEqual(p2.data.docs.length, 5);
  assert.strictEqual(p2.data.next, null);
  assert.strictEqual((await call({ action: 'dump', collection: '../x' }, auth)).data.error, 'INVALID_COLLECTION');
  assert.strictEqual((await call({ action: 'nope' }, auth)).status, 400);

  assert.strictEqual(writes, 0, 'never writes');
  console.log('admin-read tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
