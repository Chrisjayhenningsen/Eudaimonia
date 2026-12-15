// Cached copy of the promotions list, so page views don't each read every
// promotion from Firestore.
//
// GET /.netlify/functions/promotions-feed
//   -> { documents: [...Firestore REST documents...], generatedAt }
//
// The response has exactly the shape the Firestore REST list returns, so the
// web app and widget parse it with the same code (app/js/api.js). It reads
// the same public collection clients already read, through the same REST
// API, so it can't expose anything Firestore rules don't already allow.
//
// Caching is done by Netlify's CDN, not by this function:
//   s-maxage=900               – served from cache for 15 minutes
//   stale-while-revalidate     – after that, cached copy still served while
//                                one background call refreshes it
//   durable                    – shared across Netlify's edge locations, so
//                                one refresh serves the whole world
// So Firestore is read about once per 15 minutes whatever the traffic.
// Browsers are told not to keep their own copy (the app has its own cache).
// Failures are never cached; clients then fall back to Firestore directly.
//
// Check it's working after a deploy: the response's Cache-Status header
// shows "hit" on repeat requests.

const PROJECT = 'eudaimonia-350ce';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/promotions`;
const MAX_PAGES = 10; // 3000 promotions; past that, rethink this

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET' }, body: '' };
  }
  if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method not allowed' };

  try {
    const documents = [];
    let pageToken = '';
    for (let i = 0; i < MAX_PAGES; i++) {
      const url = BASE + '?pageSize=300' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
      const res = await fetch(url);
      if (!res.ok) throw new Error('Firestore ' + res.status);
      const data = await res.json();
      if (Array.isArray(data.documents)) documents.push(...data.documents);
      pageToken = data.nextPageToken || '';
      if (!pageToken) break;
    }
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=0, must-revalidate',
        'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=900, stale-while-revalidate=3600',
      },
      body: JSON.stringify({ documents, generatedAt: new Date().toISOString() }),
    };
  } catch (err) {
    console.error('promotions-feed error:', err);
    return {
      statusCode: 502,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Netlify-CDN-Cache-Control': 'no-store' },
      body: JSON.stringify({ error: 'upstream' }),
    };
  }
};
