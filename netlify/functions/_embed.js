// Pure helpers for the blog embed (sites that host Eudaimonia picks).
// No Firebase here, so node tests can load it directly
// (see app/tests/embed.test.js).
//
// MONEY MODEL
// Earnings are kept in milli-tokens (integers): 1 token = 1000 milli. A
// click charged to a promotion's budget burns 1 token of advertiser money;
// the hosting site is credited shareMilli of that (default 300 = 30%).
// Integers mean repeated +300s never drift the way 0.3 floats would.
//
// A site's ledger has three running totals, all only ever increased:
//   earnedMilli   – everything credited from clicks
//   claimedMilli  – moved into the owner's token balance (whole tokens only)
//   paidOutMilli  – paid out as cash (not built; always 0 for now)
// available = earned - claimed - paidOut. Keeping cash as its own column
// is what lets a cash payout be added later without rewriting history.

const MILLI_PER_TOKEN = 1000;
const DEFAULT_SHARE_MILLI = 300; // 30% of each charged click

// Credit limits (anti self-clicking). A click over these is still recorded
// and charged by record-click's own limits as usual; it just earns the host
// nothing.
const CREDIT_PER_IP_SITE_PER_DAY = 3;  // one visitor, one site
const CREDIT_PER_SITE_PER_DAY = 500;   // whole site; raise per site if real traffic needs it
const REGISTER_PER_UID_PER_DAY = 10;

const SITE_ID_RE = /^[a-f0-9]{20}$/;

// "https://www.MyBlog.com/posts/1" -> "myblog.com". Returns '' if it isn't a
// plausible public hostname (needs a dot; no IPs, ports or localhost).
function normaliseDomain(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = 'https://' + s;
  let host;
  try { host = new URL(s).hostname; } catch (e) { return ''; }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (host.length > 253 || !host.includes('.')) return '';
  if (/^\d+(\.\d+){3}$/.test(host)) return '';
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) return '';
  return host;
}

// Does the page the click came from belong to the registered domain?
// Subdomains count (blog.example.com under example.com).
function hostMatches(host, domain) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const d = String(domain || '').toLowerCase();
  if (!h || !d) return false;
  return h === d || h.endsWith('.' + d);
}

function availableMilli(site) {
  const s = site || {};
  return Math.max(0, (s.earnedMilli || 0) - (s.claimedMilli || 0) - (s.paidOutMilli || 0));
}

function claimableTokens(site) {
  return Math.floor(availableMilli(site) / MILLI_PER_TOKEN);
}

// Should this charged click earn the site anything? Pure, so the rules can
// be tested without Firestore. A blogger's own ads on their own site do earn
// credit: clicking one costs them 1 token to get 0.3 back, so there's nothing
// to game, and it's a fair perk for promoting their own work. `budgetBefore` is the promotion's budget
// before this click; a click on an empty budget charges nobody, so there is
// nothing to share.
function creditFor({ site, promo, budgetBefore, host, limitsOk }) {
  if (!site || site.active === false) return { credit: 0, reason: 'NO_SITE' };
  if (!limitsOk) return { credit: 0, reason: 'LIMIT' };
  if (!(budgetBefore > 0)) return { credit: 0, reason: 'NO_BUDGET' };
  if (!hostMatches(host, site.domain)) return { credit: 0, reason: 'WRONG_HOST' };
  const share = Number.isInteger(site.shareMilli) ? site.shareMilli : DEFAULT_SHARE_MILLI;
  return { credit: Math.max(0, Math.min(MILLI_PER_TOKEN, share)), reason: 'OK' };
}

module.exports = {
  MILLI_PER_TOKEN, DEFAULT_SHARE_MILLI,
  CREDIT_PER_IP_SITE_PER_DAY, CREDIT_PER_SITE_PER_DAY, REGISTER_PER_UID_PER_DAY,
  SITE_ID_RE,
  normaliseDomain, hostMatches, availableMilli, claimableTokens, creditFor,
};
