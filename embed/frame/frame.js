// Eudaimonia blog embed: the page inside the iframe that embed/widget.js puts
// on someone's site. URL: /embed/frame/?site=<siteId>&host=<hostname>
//   &theme=light|dark (optional) &n=1-4 picks (default 3) &preview=1 (owner page)
//
// Two states:
//   no goals saved here -> the mission and the one question
//   goals saved         -> top picks, ranked exactly as in the web app
//
// Storage: this page runs as a third-party frame, so browsers give it its own
// storage per hosting site. A visitor's goals typed on one blog stay on that
// blog; they are not the web app's profile and never leave this browser
// (except as anonymous phrases if sharing is ticked, as in the web app).
//
// Preview mode (the owner's setup page frames this on our own origin, where
// storage IS shared with /app): nothing is saved and no click is recorded, so
// previewing can't overwrite the owner's own web profile or spend budgets.
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var siteId = /^[a-f0-9]{20}$/.test(params.get('site') || '') ? params.get('site') : '';
  var preview = params.get('preview') === '1';
  var count = Math.min(4, Math.max(1, parseInt(params.get('n') || '3', 10) || 3));
  var theme = params.get('theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);

  function hostFrom(s) {
    try { return new URL(s).hostname; } catch (e) { return ''; }
  }
  var host = (params.get('host') || hostFrom(document.referrer) || '').toLowerCase().slice(0, 253);
  var shownHost = host.replace(/^www\./, '');

  var memGoals = null; // preview only
  var lastClickAt = {};
  var exposuresBumped = false;

  function $(id) { return document.getElementById(id); }
  function show(node, on) { node.hidden = !on; }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { n.appendChild(c); });
    return n;
  }

  function getGoals() { return preview ? memGoals : EudStore.get('moveToward', ''); }
  function setGoals(text) {
    if (preview) { memGoals = text; return; }
    EudStore.setMany({ moveToward: text, shareKeywords: $('share').checked });
  }

  // ── Height: tell the hosting page how tall to make the iframe ──────────
  var lastHeight = 0;
  function postHeight() {
    var h = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (h === lastHeight || window.parent === window) return;
    lastHeight = h;
    window.parent.postMessage({ type: 'eudaimonia:height', height: h }, '*');
  }

  // ── Cards ──────────────────────────────────────────────────────────────
  function safeUrl(url) {
    try {
      var u = new URL(url);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
    } catch (e) { return null; }
  }
  function domainOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
  }

  function onOpened(promo) {
    // Synchronous inside the tap; the link itself opens the tab.
    var now = Date.now();
    if (lastClickAt[promo.id] && now - lastClickAt[promo.id] < 10000) return;
    lastClickAt[promo.id] = now;
    if (preview) return;
    var ex = EudStore.get('promoExposures', {});
    if (ex[promo.id]) { delete ex[promo.id]; EudStore.set('promoExposures', ex); }
    EudApi.recordClick(promo.id, siteId ? { siteId: siteId, host: host } : null);
  }

  function card(promo) {
    var href = safeUrl(promo.url);
    var kids = [];
    if (domainOf(promo.url)) kids.push(el('div', { class: 'card-domain', text: domainOf(promo.url) }));
    kids.push(el('h3', { class: 'card-title', text: promo.title || domainOf(promo.url) || 'Untitled pick' }));
    if (promo.description) kids.push(el('p', { class: 'card-desc', text: promo.description }));
    if (!href) return el('div', { class: 'card' }, kids);
    kids.push(el('span', { class: 'card-open', text: 'Open ↗' }));
    var a = el('a', { class: 'card', href: href, target: '_blank', rel: 'noopener' }, kids);
    a.addEventListener('click', function () { onOpened(promo); });
    a.addEventListener('auxclick', function (e) { if (e.button === 1) onOpened(promo); });
    return a;
  }

  function bumpExposures(shownIds, poolIds) {
    if (preview || exposuresBumped || !shownIds.length) return;
    exposuresBumped = true;
    var ex = EudStore.get('promoExposures', {});
    shownIds.forEach(function (id) { ex[id] = (ex[id] || 0) + 1; });
    var keep = {};
    poolIds.forEach(function (id) { keep[id] = true; });
    Object.keys(ex).forEach(function (id) { if (!keep[id]) delete ex[id]; });
    EudStore.set('promoExposures', ex);
  }

  // ── Views ──────────────────────────────────────────────────────────────
  function status(text) {
    $('status').textContent = text || '';
    show($('status'), !!text);
  }

  function renderIntro() {
    show($('picks'), false);
    status('');
    $('goals').value = getGoals() || '';
    show($('intro'), true);
    postHeight();
  }

  async function renderPicks(popularOnly) {
    show($('intro'), false);
    show($('picks'), false);
    status('Finding picks…');
    postHeight();

    var pool = await EudApi.getPromotionPool(false);
    if (pool.state === 'failed') {
      status("I couldn't load any picks just now.");
      postHeight();
      return;
    }
    var exposures = preview ? {} : EudStore.get('promoExposures', {});
    var goals = popularOnly ? '' : (getGoals() || '');
    var ranked = goals ? EudMatch.rankPicks(pool.promos, { moveToward: goals }, exposures) : [];
    var shown = ranked.slice(0, count);
    var note;
    if (shown.length) {
      note = 'Picks for what you’re working towards.';
    } else {
      shown = EudMatch.unmatchedPicks(pool.promos, []).slice(0, count);
      note = goals
        ? 'Nothing matches your goals yet, so here are a few others.'
        : 'A few picks from people building things.';
    }
    if (!shown.length) {
      status('Nothing has been shared yet. Check back in a few days.');
      postHeight();
      return;
    }

    var list = $('cards');
    list.textContent = '';
    shown.forEach(function (p) { list.appendChild(card(p)); });
    $('picksNote').textContent = note;
    $('edit').textContent = goals ? 'Change my goals' : 'Match to my goals';
    status('');
    show($('picks'), true);
    bumpExposures(shown.map(function (p) { return p.id; }), pool.promos.map(function (p) { return p.id; }));
    postHeight();
  }

  function submit() {
    var text = $('goals').value.trim();
    if (text.length < 3) {
      show($('goalsError'), true);
      $('goals').focus();
      postHeight();
      return;
    }
    show($('goalsError'), false);
    setGoals(text);
    if (!preview && $('share').checked) EudApi.aggregateKeywords({ moveToward: text });
    renderPicks(false);
  }

  // ── Start ──────────────────────────────────────────────────────────────
  if (shownHost) {
    Array.prototype.forEach.call(document.querySelectorAll('.hostname'), function (n) { n.textContent = shownHost; });
  }
  $('go').addEventListener('click', submit);
  $('skip').addEventListener('click', function () { renderPicks(true); });
  $('edit').addEventListener('click', renderIntro);
  $('goals').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(postHeight).observe(document.documentElement);
  window.addEventListener('load', postHeight);

  if (getGoals()) renderPicks(false); else renderIntro();
})();
