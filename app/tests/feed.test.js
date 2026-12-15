// Run: node app/tests/feed.test.js
// promotions-feed: pages through Firestore, returns the REST shape with CDN
// cache headers, and never asks the CDN to cache a failure.
const assert = require('assert');
const path = require('path');
const { handler } = require(path.join(__dirname, '../../netlify/functions/promotions-feed.js'));

const doc = (id) => ({ name: 'projects/p/databases/(default)/documents/promotions/' + id, fields: {} });
let calls = [];

(async () => {
  global.fetch = async (url) => {
    calls.push(url);
    const page2 = url.includes('pageToken=T2');
    return { ok: true, json: async () => (page2 ? { documents: [doc('c')] } : { documents: [doc('a'), doc('b')], nextPageToken: 'T2' }) };
  };
  let r = await handler({ httpMethod: 'GET' });
  assert.strictEqual(r.statusCode, 200);
  const body = JSON.parse(r.body);
  assert.deepStrictEqual(body.documents.map((d) => d.name.split('/').pop()), ['a', 'b', 'c']);
  assert.strictEqual(calls.length, 2);
  assert.ok(/durable/.test(r.headers['Netlify-CDN-Cache-Control']) && /s-maxage=900/.test(r.headers['Netlify-CDN-Cache-Control']));
  assert.ok(/max-age=0/.test(r.headers['Cache-Control']), 'browsers keep no copy of their own');

  global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  r = await handler({ httpMethod: 'GET' });
  assert.strictEqual(r.statusCode, 502);
  assert.strictEqual(r.headers['Netlify-CDN-Cache-Control'], 'no-store');

  assert.strictEqual((await handler({ httpMethod: 'POST' })).statusCode, 405);
  console.log('feed tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
