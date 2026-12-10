// Owner page for the blog embed (/embed/). Same origin as /app, so it uses
// the same anonymous account and saved email (promoterEmail). Every request
// goes through EudApi.embedSite -> the embed-site function.
(function () {
  'use strict';

  // This page's own origin, so a deploy preview hands out a snippet that
  // loads the preview's widget (production's until this is merged).
  var ORIGIN = location.origin;
  var sites = EudStore.get('mySites', []); // [{ siteId, domain }], device copy

  function $(id) { return document.getElementById(id); }
  function show(n, on) { n.hidden = !on; }

  function tokens(milli) {
    var m = milli || 0;
    return (Math.round(m / 100) / 10).toLocaleString('en-CA', { minimumFractionDigits: m % 1000 ? 1 : 0, maximumFractionDigits: 1 });
  }

  function snippet(siteId) {
    return '<div data-eudaimonia-site="' + siteId + '"></div>\n' +
      '<script src="' + ORIGIN + '/embed/widget.js" async></script>';
  }

  var MESSAGES = {
    INVALID_DOMAIN: "That doesn't look like a site address. Try something like myblog.com.",
    INVALID_EMAIL: "That email doesn't look right.",
    rate_limited: "That's a lot of sites for one day. Try again tomorrow.",
    AUTH_REQUIRED: "I couldn't sign you in anonymously. A VPN or content blocker is the usual cause.",
    NETWORK: "I couldn't reach the server. Nothing was changed, so it's safe to try again.",
    NOTHING_TO_CLAIM: 'There isn’t a whole token to move yet.'
  };
  function message(code) { return MESSAGES[code] || ('Something went wrong (' + code + ').'); }

  function remember(site) {
    if (!sites.some(function (s) { return s.siteId === site.siteId; })) {
      sites.push({ siteId: site.siteId, domain: site.domain });
      EudStore.set('mySites', sites);
    }
  }

  // ── One site's panel ──────────────────────────────────────────────────
  var panels = {};

  function fill(panel, s) {
    panel.querySelector('.site-domain').textContent = s.domain;
    panel.querySelector('.f-clicks').textContent = (s.creditedClicks || 0).toLocaleString('en-CA');
    panel.querySelector('.f-earned').textContent = tokens(s.earnedMilli);
    panel.querySelector('.f-avail').textContent = tokens(s.availableMilli);
    var claim = panel.querySelector('.claim');
    var n = s.claimableTokens || 0;
    claim.textContent = n ? ('Move ' + n + (n === 1 ? ' token' : ' tokens') + ' to my balance') : 'Nothing to move yet';
    claim.disabled = !n;
  }

  function panelFor(s) {
    if (panels[s.siteId]) { fill(panels[s.siteId], s); return panels[s.siteId]; }
    var panel = $('siteTpl').content.firstElementChild.cloneNode(true);
    panel.querySelector('.snippet code').textContent = snippet(s.siteId);

    panel.querySelector('.copy').addEventListener('click', function (e) {
      var btn = e.currentTarget;
      var text = snippet(s.siteId);
      var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy snippet'; }, 2000); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { selectCode(panel); });
      } else selectCode(panel);
    });

    panel.querySelector('.preview').addEventListener('toggle', function (e) {
      var slot = panel.querySelector('.preview-slot');
      if (!e.currentTarget.open || slot.firstChild) return;
      var f = document.createElement('iframe');
      f.title = 'Preview of your Eudaimonia picks';
      f.src = 'frame/?preview=1&site=' + s.siteId + '&host=' + encodeURIComponent(s.domain);
      slot.appendChild(f);
    });

    panel.querySelector('.refresh').addEventListener('click', async function (e) {
      var btn = e.currentTarget;
      btn.disabled = true;
      var r = await EudApi.embedSite('status', { siteId: s.siteId });
      btn.disabled = false;
      if (r.ok) fill(panel, r.data.site);
      else note(panel, message(r.code));
    });

    panel.querySelector('.claim').addEventListener('click', async function (e) {
      var btn = e.currentTarget;
      btn.disabled = true;
      var r = await EudApi.embedSite('claim', { siteId: s.siteId });
      if (r.ok) {
        fill(panel, r.data.site);
        EudStore.set('cachedBalance', r.data.balance);
        note(panel, 'Moved ' + r.data.claimed + (r.data.claimed === 1 ? ' token' : ' tokens') + '. Your balance is now ' + r.data.balance + '.');
      } else {
        btn.disabled = false;
        note(panel, message(r.code));
      }
    });

    fill(panel, s);
    panels[s.siteId] = panel;
    $('siteList').appendChild(panel);
    show($('sites'), true);
    return panel;
  }

  function note(panel, text) {
    var n = panel.querySelector('.claim-msg');
    n.textContent = text;
    show(n, true);
  }

  function selectCode(panel) {
    var r = document.createRange();
    r.selectNodeContents(panel.querySelector('.snippet code'));
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // ── Register ──────────────────────────────────────────────────────────
  async function register() {
    var btn = $('regBtn');
    var err = $('regError');
    show(err, false);
    var domain = $('domain').value.trim();
    var email = $('email').value.trim();
    if (!domain) { err.textContent = message('INVALID_DOMAIN'); show(err, true); $('domain').focus(); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = message('INVALID_EMAIL'); show(err, true); $('email').focus(); return; }

    btn.disabled = true;
    btn.textContent = 'Setting up…';
    var r = await EudApi.embedSite('register', { domain: domain, email: email });
    btn.disabled = false;
    btn.textContent = 'Get my snippet';
    if (!r.ok) { err.textContent = message(r.code); show(err, true); return; }

    EudStore.set('promoterEmail', email);
    remember(r.data.site);
    var panel = panelFor(r.data.site);
    $('domain').value = '';
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Preview frames report their height, as they do to widget.js.
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || e.data.type !== 'eudaimonia:height') return;
    Array.prototype.forEach.call(document.querySelectorAll('.preview-slot iframe'), function (f) {
      if (f.contentWindow === e.source) f.style.height = Math.min(2000, Math.max(60, Math.round(e.data.height))) + 'px';
    });
  });

  // ── Start ─────────────────────────────────────────────────────────────
  $('email').value = EudStore.get('promoterEmail', '');
  $('regBtn').addEventListener('click', register);

  // Show what this device knows straight away, then refresh from the server.
  // The server list also recovers sites registered from this account if the
  // device copy was lost (same browser, cleared only mySites).
  sites.forEach(function (s) {
    panelFor({ siteId: s.siteId, domain: s.domain, creditedClicks: 0, earnedMilli: 0, availableMilli: 0, claimableTokens: 0 });
  });
  if (EudStore.get('userId', '')) {
    EudApi.embedSite('list').then(function (r) {
      if (!r.ok) return;
      r.data.sites.forEach(function (s) { remember(s); panelFor(s); });
    });
  }
})();
