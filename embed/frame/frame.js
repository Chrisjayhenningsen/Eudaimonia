// Eudaimonia blog embed: the page inside the iframe that embed/widget.js puts
// on someone's site. URL: /embed/frame/?site=<siteId>&host=<hostname>
//   &theme=light|dark (optional) &size=compact|full (default compact)
//   &n=1-4 picks (default 1 compact, 3 full) &preview=1 (owner page)
//
// Compact: one pick and one line under it. With no goals, the pick is generic
// and the line says so ("This ad is generic. Match it to your goals"); the
// question only opens if the reader asks for it. The mission sits behind ⓘ.
// Full: the original layout, which leads with the mission and the question.
//
// Page context: on start the frame asks widget.js for a few frequent words
// from the hosting page (eudaimonia:ready -> eudaimonia:context). When the
// reader has no goals, or nothing matches them, the pick is matched to those
// words before falling back to a generic one. The words stay in this frame.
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
// Linking (optional): "Use my Eudaimonia goals" opens /embed/link/ as a
// first-party window, which hands this frame the web app's anonymous sign-in.
// The frame then reads the account's synced goals (users/{uid}.syncedProfile)
// on each load, so check-ins in the web app show up here and on every other
// linked site. The local goals above stay as the fallback.
//
// Preview mode (the owner's setup page frames this on our own origin, where
// storage IS shared with /app): nothing is saved and no click is recorded, so
// previewing can't overwrite the owner's own web profile or spend budgets.
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var siteId = /^[a-f0-9]{20}$/.test(params.get('site') || '') ? params.get('site') : '';
  var preview = params.get('preview') === '1';
  var compact = params.get('size') !== 'full';
  if (compact) document.documentElement.classList.add('compact');
  var count = Math.min(4, Math.max(1, parseInt(params.get('n') || (compact ? '1' : '3'), 10) || 1));
  var theme = params.get('theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);

  function hostFrom(s) {
    try { return new URL(s).hostname; } catch (e) { return ''; }
  }
  var host = (params.get('host') || hostFrom(document.referrer) || '').toLowerCase().slice(0, 253);
  var shownHost = host.replace(/^www\./, '');

  var memGoals = null; // preview only
  var pendingNonce = '';
  var synced = null;    // the linked account's goals, once read
  var pageWords = [];   // from the hosting page, via widget.js

  // Ask the hosting page for context; give up after 600ms so an old snippet
  // (or data-context="off" on a slow page) never holds the widget back.
  function getPageContext() {
    if (preview || window.parent === window) return Promise.resolve();
    return new Promise(function (resolve) {
      var done = false;
      function finish() { if (!done) { done = true; window.removeEventListener('message', onCtx); resolve(); } }
      function onCtx(e) {
        if (e.source !== window.parent || !e.data || e.data.type !== 'eudaimonia:context') return;
        if (Array.isArray(e.data.words)) {
          pageWords = e.data.words.filter(function (w) { return typeof w === 'string' && /^[a-z\u00e0-\u024f]{4,30}$/.test(w); }).slice(0, 20);
        }
        finish();
      }
      window.addEventListener('message', onCtx);
      window.parent.postMessage({ type: 'eudaimonia:ready' }, '*');
      setTimeout(finish, 600);
    });
  }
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
  function isLinked() { return !preview && !!EudStore.get('linkedAccount', false); }

  // The profile picks are ranked against: the linked account's goals if
  // there are any, otherwise what was typed into this widget.
  function activeProfile() {
    if (isLinked() && synced) return synced;
    var g = getGoals();
    return g ? { moveToward: g } : null;
  }

  // ── Linking ────────────────────────────────────────────────────────────
  function startLink() {
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    pendingNonce = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    var url = location.origin + '/embed/link/?nonce=' + pendingNonce + '&host=' + encodeURIComponent(shownHost);
    var w = window.open(url, 'eudaimonia-link', 'popup,width=460,height=680');
    if (!w) status('Your browser blocked the window. Allow pop-ups for this site and try again.');
    postHeight();
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || e.data.type !== 'eudaimonia:link') return;
    if (!pendingNonce || e.data.nonce !== pendingNonce) return;
    pendingNonce = '';
    if (typeof e.data.userId !== 'string' || typeof e.data.refreshToken !== 'string') return;
    ['authToken', 'tokenExpiry'].forEach(function (k) { EudStore.remove(k); });
    EudStore.setMany({ userId: e.data.userId, refreshToken: e.data.refreshToken, linkedAccount: true });
    loadSynced().then(function () { renderPicks(false); });
  });

  function unlink(quiet) {
    ['authToken', 'tokenExpiry', 'userId', 'refreshToken', 'linkedAccount', 'syncedProfileCache']
      .forEach(function (k) { EudStore.remove(k); });
    synced = null;
    if (quiet === true) return;
    if (getGoals()) renderPicks(false); else renderIntro();
  }

  // Read the account's goals; fall back to the last copy if the read fails.
  // If the account no longer has any (sync turned off in the web app), the
  // link is dropped rather than showing stale goals.
  async function loadSynced() {
    if (!isLinked()) return;
    var r = await EudApi.getSyncedProfile();
    if (r.live && !r.profile) { unlink(true); return; }
    if (r.profile) {
      synced = r.profile;
      EudStore.set('syncedProfileCache', r.profile);
    } else {
      synced = EudStore.get('syncedProfileCache', null);
    }
  }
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

  // The one line under a compact pick: says whether the ad is generic or
  // matched, and offers the next step.
  function setCompactNote(matched, hasGoals, pageMatched) {
    var n = $('compactNote');
    n.textContent = '';
    var linked = isLinked() && !!synced;
    function btn(text, fn) {
      var b = el('button', { class: 'link', type: 'button', text: text });
      b.addEventListener('click', fn);
      return b;
    }
    function editLink(text) {
      return el('a', { href: location.origin + '/app/#/profile', target: '_blank', rel: 'noopener', text: text });
    }
    if (matched) {
      n.appendChild(document.createTextNode(linked ? 'Matched to your Eudaimonia goals · ' : 'Matched to your goals · '));
      n.appendChild(linked ? editLink('Edit') : btn('Change', renderIntro));
      if (linked) {
        n.appendChild(document.createTextNode(' · '));
        n.appendChild(btn('Stop using them here', function () { unlink(false); }));
      }
    } else if (hasGoals) {
      n.appendChild(document.createTextNode('Nothing matches your goals yet. '));
      n.appendChild(linked ? editLink('Edit your goals') : btn('Change your goals', renderIntro));
    } else {
      n.appendChild(document.createTextNode(pageMatched ? 'This ad matches this page. ' : 'This ad is generic. '));
      n.appendChild(btn('Match it to your goals', renderIntro));
    }
    show(n, true);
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
    var profile = popularOnly ? null : activeProfile();
    var goals = profile ? profile.moveToward : '';
    // A linked visitor's own picks are left out, as in the web app.
    var me = isLinked() ? EudStore.get('userId', '') : '';
    var promos = me ? pool.promos.filter(function (p) { return p.userId !== me; }) : pool.promos;
    var ranked = goals ? EudMatch.rankPicks(promos, profile, exposures) : [];
    var shown = ranked.slice(0, count);
    var matched = shown.length > 0;
    var note;
    if (!shown.length && pageWords.length) {
      shown = EudMatch.rankPicks(promos, { moveToward: pageWords.join(' ') }, exposures).slice(0, count);
    }
    var pageMatched = !matched && shown.length > 0;
    if (matched) {
      note = 'Picks for what you’re working towards.';
    } else if (shown.length) {
      note = goals
        ? 'Nothing matches your goals yet, so here are picks related to this page.'
        : 'Picks related to this page.';
    } else {
      shown = EudMatch.unmatchedPicks(promos, []).slice(0, count);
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
    if (compact) setCompactNote(matched, !!goals, pageMatched);
    $('edit').textContent = goals ? 'Change my goals' : 'Match to my goals';
    var linkedNow = isLinked() && !!synced;
    show($('edit'), !linkedNow);
    show($('linkedRow'), linkedNow);
    show($('unlinkedRow'), !preview && !linkedNow);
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
  if (compact) $('skip').textContent = 'Not now';
  $('skip').addEventListener('click', function () { renderPicks(!compact); });
  $('about').addEventListener('click', function () {
    var open = $('aboutNote').hidden;
    show($('aboutNote'), open);
    $('about').setAttribute('aria-expanded', String(open));
    postHeight();
  });
  $('edit').addEventListener('click', renderIntro);
  $('unlink').addEventListener('click', function () { unlink(false); });
  $('linkedRow').querySelector('a').href = location.origin + '/app/#/profile';
  Array.prototype.forEach.call(document.querySelectorAll('.linkBtn'), function (b) { b.addEventListener('click', startLink); });
  if (preview) Array.prototype.forEach.call(document.querySelectorAll('.linkrow'), function (n) { n.hidden = true; });
  $('goals').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(postHeight).observe(document.documentElement);
  window.addEventListener('load', postHeight);

  (async function () {
    status('Finding picks…');
    await Promise.all([getPageContext(), isLinked() ? loadSynced() : null]);
    if (compact || activeProfile()) renderPicks(false); else renderIntro();
  })();
})();
