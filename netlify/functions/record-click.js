// Records a click on a promotion: decrement its budget, increment its clicks —
// server-side and transactional, so budgets can't be forged or driven negative.
//
// Replaces the direct client PATCH in content.js. No auth is required (any
// viewer who clicks a recommendation triggers this), but the transaction
// guards budget > 0 so a promo can never be charged below zero.
//
// RATE LIMITING (anti click-fraud): this endpoint is the most abusable one —
// hammering it drains a competitor's promotion budget. We apply two Firestore-
// backed limits before doing anything:
//   • per-IP burst        — 40 requests / minute across all promos, to stop a
//                           script spraying clicks over many promotions.
//   • per-(IP, promo)     —  5 requests / hour on any single promo, so one
//                           source can't drain one promo's budget.
// Over-limit requests are dropped entirely (not counted, not charged) with 429.
// The limiter fails open, so a Firestore hiccup can never break click recording.
//
// BLOG EMBED: a click made inside the embed (embed/frame) also carries
// { siteId, host }. If the click actually charged budget, the hosting site is
// credited its share (default 30%) in the same transaction, with one ledger
// row in `siteCredits` for audit (and for any future cash payout). Rules for
// whether a click earns anything are in _embed.js creditFor(). A click without
// siteId behaves exactly as before.

const { db, FieldValue, json, preflight, clientIp, checkRateLimit } = require('./_admin');
const E = require('./_embed');

exports.handler = async (event) => {
  const pre = preflight(event);
  if (pre) return pre;
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  let promoId, siteId, host;
  try { ({ promoId, siteId, host } = JSON.parse(event.body)); } catch (e) { return json(400, { error: 'Invalid body' }); }
  if (!promoId) return json(400, { error: 'Missing promoId' });
  // A malformed siteId is ignored rather than refused: the click itself is
  // still real and still counts.
  if (typeof siteId !== 'string' || !E.SITE_ID_RE.test(siteId)) siteId = null;
  host = typeof host === 'string' ? host.slice(0, 253) : '';

  // ── Rate limits (checked before any write) ────────────────────────────────
  const ip = clientIp(event);
  const burst = await checkRateLimit(`click:${ip}`, 40, 60);
  if (!burst.allowed) return json(429, { error: 'rate_limited' });
  const perPromo = await checkRateLimit(`click:${ip}:${promoId}`, 5, 3600);
  if (!perPromo.allowed) return json(429, { error: 'rate_limited' });

  // Credit limits only matter for embed clicks. Checked outside the
  // transaction (they are their own transactions) and before it.
  let limitsOk = false;
  if (siteId) {
    const perVisitor = await checkRateLimit(`sitecredit:${ip}:${siteId}`, E.CREDIT_PER_IP_SITE_PER_DAY, 86400);
    const perSite = perVisitor.allowed
      ? await checkRateLimit(`sitecredit:${siteId}`, E.CREDIT_PER_SITE_PER_DAY, 86400)
      : { allowed: false };
    limitsOk = perVisitor.allowed && perSite.allowed;
  }

  try {
    const promoRef = db.collection('promotions').doc(promoId);
    const siteRef = siteId ? db.collection('sites').doc(siteId) : null;
    const result = await db.runTransaction(async (tx) => {
      // Firestore transactions: every read before any write.
      const snap = await tx.get(promoRef);
      if (!snap.exists) throw new Error('PROMO_NOT_FOUND');
      const siteSnap = siteRef ? await tx.get(siteRef) : null;

      const promo = snap.data();
      const budget = promo.budget || 0;
      // Always count the click; only spend budget if there's budget left.
      tx.update(promoRef, {
        clicks: FieldValue.increment(1),
        ...(budget > 0 ? { budget: budget - 1 } : {}),
      });

      let credited = 0;
      if (siteSnap) {
        const site = siteSnap.exists ? siteSnap.data() : null;
        const c = E.creditFor({ site, promo, budgetBefore: budget, host, limitsOk });
        if (c.credit > 0) {
          credited = c.credit;
          const now = new Date().toISOString();
          tx.update(siteRef, {
            earnedMilli: FieldValue.increment(c.credit),
            creditedClicks: FieldValue.increment(1),
            lastCreditAt: now,
          });
          tx.set(db.collection('siteCredits').doc(), {
            siteId, promoId, milli: c.credit, at: now,
          });
        }
      }
      return { budget: Math.max(0, budget - 1), credited };
    });
    return json(200, { ok: true, budget: result.budget, ...(siteId ? { creditedMilli: result.credited } : {}) });
  } catch (err) {
    if (err.message === 'PROMO_NOT_FOUND') return json(404, { error: err.message });
    console.error('record-click error:', err);
    return json(500, { error: 'Internal error' });
  }
};
