// Run: node app/tests/embed.test.js   (no dependencies)
// Tests the blog-embed money rules (_embed.js) and the two functions that
// move credit (record-click with a siteId, embed-site) against an in-memory
// stand-in for Firestore, injected in place of _admin.
const assert = require('assert');
const path = require('path');

const FN = path.join(__dirname, '../../netlify/functions');
const E = require(path.join(FN, '_embed.js'));

// ── Pure rules ────────────────────────────────────────────────────────────
assert.strictEqual(E.normaliseDomain('https://www.MyBlog.com/posts/1'), 'myblog.com');
assert.strictEqual(E.normaliseDomain('blog.example.co.uk'), 'blog.example.co.uk');
assert.strictEqual(E.normaliseDomain('localhost'), '');
assert.strictEqual(E.normaliseDomain('10.0.0.1'), '');
assert.strictEqual(E.normaliseDomain('javascript:alert(1)'), '');
assert.strictEqual(E.normaliseDomain(''), '');

assert.ok(E.hostMatches('www.myblog.com', 'myblog.com'));
assert.ok(E.hostMatches('notes.myblog.com', 'myblog.com'));
assert.ok(!E.hostMatches('evilmyblog.com', 'myblog.com'));
assert.ok(!E.hostMatches('', 'myblog.com'));

assert.strictEqual(E.claimableTokens({ earnedMilli: 2900, claimedMilli: 1000 }), 1);
assert.strictEqual(E.availableMilli({ earnedMilli: 2900, claimedMilli: 1000, paidOutMilli: 500 }), 1400);

const site = { ownerUid: 'owner', domain: 'myblog.com', active: true, shareMilli: 300 };
const ok = { site, promo: { userId: 'builder' }, budgetBefore: 3, host: 'myblog.com', limitsOk: true };
assert.deepStrictEqual(E.creditFor(ok), { credit: 300, reason: 'OK' });
assert.strictEqual(E.creditFor(Object.assign({}, ok, { budgetBefore: 0 })).reason, 'NO_BUDGET');
assert.strictEqual(E.creditFor(Object.assign({}, ok, { host: 'other.com' })).reason, 'WRONG_HOST');
assert.strictEqual(E.creditFor(Object.assign({}, ok, { promo: { userId: 'owner' } })).credit, 300, 'own ads earn credit too');
assert.strictEqual(E.creditFor(Object.assign({}, ok, { limitsOk: false })).reason, 'LIMIT');
assert.strictEqual(E.creditFor(Object.assign({}, ok, { site: null })).reason, 'NO_SITE');
assert.strictEqual(E.creditFor(Object.assign({}, ok, { site: Object.assign({}, site, { active: false }) })).reason, 'NO_SITE');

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

const click = require(path.join(FN, 'record-click.js')).handler;
const embed = require(path.join(FN, 'embed-site.js')).handler;

const post = (body, headers) => ({ httpMethod: 'POST', headers: headers || {}, body: JSON.stringify(body) });
const call = async (h, body, headers) => { const r = await h(post(body, headers)); return { status: r.statusCode, data: JSON.parse(r.body) }; };
const owner = { authorization: 'Bearer owner' };

(async () => {
  // Register: validation, then idempotent
  assert.strictEqual((await call(embed, { action: 'register', domain: 'localhost', email: 'a@b.co' }, owner)).data.error, 'INVALID_DOMAIN');
  assert.strictEqual((await call(embed, { action: 'register', domain: 'myblog.com', email: 'nope' }, owner)).data.error, 'INVALID_EMAIL');
  assert.strictEqual((await call(embed, { action: 'register', domain: 'myblog.com', email: 'a@b.co' }, {})).status, 401);
  const reg = await call(embed, { action: 'register', domain: 'https://www.myblog.com/', email: 'Me@Example.com' }, owner);
  assert.strictEqual(reg.status, 200);
  assert.strictEqual(reg.data.created, true);
  const siteId = reg.data.site.siteId;
  assert.ok(E.SITE_ID_RE.test(siteId));
  assert.strictEqual(reg.data.site.domain, 'myblog.com');
  assert.ok(!JSON.stringify(store).includes('Me@Example.com') && !JSON.stringify(store).includes('me@example.com'), 'email never stored in plain text');
  const again = await call(embed, { action: 'register', domain: 'myblog.com', email: 'me@example.com' }, owner);
  assert.strictEqual(again.data.created, false);
  assert.strictEqual(again.data.site.siteId, siteId);

  // Promotions
  store['promotions/p1'] = { userId: 'builder', budget: 10, clicks: 0 };
  store['promotions/own'] = { userId: 'owner', budget: 10, clicks: 0 };
  store['promotions/empty'] = { userId: 'builder', budget: 0, clicks: 0 };

  // Plain click (no site) unchanged
  let r = await call(click, { promoId: 'p1' }, { 'x-ip': '1.1.1.1' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.creditedMilli, undefined);
  assert.strictEqual(store['promotions/p1'].budget, 9);

  // Embed click from the right host: charged and credited 30%
  r = await call(click, { promoId: 'p1', siteId, host: 'www.myblog.com' }, { 'x-ip': '2.2.2.2' });
  assert.strictEqual(r.data.creditedMilli, 300);
  assert.strictEqual(store['promotions/p1'].budget, 8);
  assert.strictEqual(store['sites/' + siteId].earnedMilli, 300);
  assert.strictEqual(Object.keys(store).filter((k) => k.startsWith('siteCredits/')).length, 1);

  // Own ad on own site: credited like any other
  r = await call(click, { promoId: 'own', siteId, host: 'myblog.com' }, { 'x-ip': '4.4.4.4' });
  assert.strictEqual(r.data.creditedMilli, 300);

  // Wrong host, empty budget, bogus site: click still counts, no credit
  r = await call(click, { promoId: 'p1', siteId, host: 'elsewhere.com' }, { 'x-ip': '3.3.3.3' });
  assert.strictEqual(r.data.creditedMilli, 0);
  r = await call(click, { promoId: 'empty', siteId, host: 'myblog.com' }, { 'x-ip': '5.5.5.5' });
  assert.strictEqual(r.data.creditedMilli, 0);
  assert.strictEqual(store['promotions/empty'].clicks, 1);
  r = await call(click, { promoId: 'p1', siteId: 'f'.repeat(20), host: 'myblog.com' }, { 'x-ip': '6.6.6.6' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.creditedMilli, 0);
  r = await call(click, { promoId: 'p1', siteId: '../../users/x', host: 'myblog.com' }, { 'x-ip': '6.6.6.7' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.creditedMilli, undefined, 'malformed siteId is ignored entirely');

  // One visitor: at most 3 credited clicks a day on one site
  for (let i = 0; i < 4; i++) {
    store['promotions/q' + i] = { userId: 'builder', budget: 5, clicks: 0 };
    r = await call(click, { promoId: 'q' + i, siteId, host: 'myblog.com' }, { 'x-ip': '7.7.7.7' });
    assert.strictEqual(r.data.creditedMilli, i < 3 ? 300 : 0, 'click ' + i);
  }
  assert.strictEqual(store['sites/' + siteId].earnedMilli, 1500);
  assert.strictEqual(store['sites/' + siteId].creditedClicks, 5);

  // Status and claim: owner only, whole tokens only
  assert.strictEqual((await call(embed, { action: 'status', siteId }, { authorization: 'Bearer stranger' })).status, 404);
  assert.strictEqual((await call(embed, { action: 'claim', siteId }, { authorization: 'Bearer stranger' })).status, 404);
  const st = await call(embed, { action: 'status', siteId }, owner);
  assert.strictEqual(st.data.site.claimableTokens, 1);
  store['users/owner'] = { tokens: 4 };
  const cl = await call(embed, { action: 'claim', siteId }, owner);
  assert.strictEqual(cl.status, 200);
  assert.strictEqual(cl.data.claimed, 1);
  assert.strictEqual(cl.data.balance, 5);
  assert.strictEqual(store['users/owner'].tokens, 5);
  assert.strictEqual(cl.data.site.availableMilli, 500);
  assert.strictEqual((await call(embed, { action: 'claim', siteId }, owner)).data.error, 'NOTHING_TO_CLAIM');

  // List recovers the owner's sites
  const ls = await call(embed, { action: 'list' }, owner);
  assert.strictEqual(ls.data.sites.length, 1);
  assert.strictEqual(ls.data.sites[0].earnedMilli, 1500);

  console.log('embed tests passed');
})().catch((e) => { console.error(e); process.exit(1); });

// ── sync-profile ──────────────────────────────────────────────────────────
(async () => {
  await new Promise((r) => setTimeout(r, 50)); // after the tests above
  const sync = require(path.join(FN, 'sync-profile.js')).handler;
  const me = { authorization: 'Bearer syncer' };
  assert.strictEqual((await call(sync, { action: 'put', profile: { moveToward: 'run' } }, {})).status, 401);
  assert.strictEqual((await call(sync, { action: 'put', profile: { moveToward: '' } }, me)).data.error, 'EMPTY_GOALS');
  const r = await call(sync, { action: 'put', profile: { moveToward: 'Run a 10k', moveAway: 'sugar', extra: 'dropped', dailyHabits: 'x'.repeat(5000) } }, me);
  assert.strictEqual(r.status, 200);
  const sp = store['users/syncer'].syncedProfile;
  assert.strictEqual(sp.moveToward, 'Run a 10k');
  assert.strictEqual(sp.moveAway, 'sugar');
  assert.strictEqual(sp.extra, undefined);
  assert.strictEqual(sp.dailyHabits.length, 4000);
  console.log('sync-profile tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
