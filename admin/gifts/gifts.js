// Admin page for gift links (/admin/gifts/). Talks only to the gifts
// function, which checks the admin key on every call; this page holds no
// privileges of its own. The key stays in this browser's localStorage.
(function () {
  'use strict';

  var FN = '/.netlify/functions/gifts';
  var KEY_STORE = 'eudAdminKey';

  function $(id) { return document.getElementById(id); }
  function show(n, on) { n.hidden = !on; }
  function key() { return $('adminKey').value.trim(); }

  try { $('adminKey').value = localStorage.getItem(KEY_STORE) || ''; } catch (e) {}
  $('adminKey').addEventListener('change', function () {
    try { localStorage.setItem(KEY_STORE, key()); } catch (e) {}
    load();
  });

  var MESSAGES = {
    NOT_ADMIN: "That admin key isn't right.",
    INVALID_TOKENS: 'Tokens must be a whole number from 1 to 500.',
    GIFT_CLAIMED: "That link has already been claimed, so it can't be revoked.",
    NETWORK: "Couldn't reach the server."
  };
  function msg(code) { return MESSAGES[code] || ('Something went wrong (' + code + ').'); }

  async function call(action, data) {
    try {
      var res = await fetch(FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ action: action, adminKey: key() }, data || {}))
      });
      var out = {};
      try { out = await res.json(); } catch (e) {}
      return res.ok ? { ok: true, data: out } : { ok: false, code: out.error || ('HTTP_' + res.status) };
    } catch (e) {
      return { ok: false, code: 'NETWORK' };
    }
  }

  function linkFor(code) { return location.origin + '/app/#/gift/' + code; }

  function day(iso) {
    try { return new Date(iso).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch (e) { return iso; }
  }

  // ── Create ────────────────────────────────────────────────────────────
  $('gCreate').addEventListener('click', async function () {
    var btn = $('gCreate');
    show($('gError'), false);
    if (!key()) { $('gError').textContent = 'Enter the admin key first.'; show($('gError'), true); $('adminKey').focus(); return; }
    btn.disabled = true;
    var r = await call('create', { tokens: $('gTokens').value, label: $('gLabel').value.trim(), note: $('gNote').value.trim() });
    btn.disabled = false;
    if (!r.ok) { $('gError').textContent = msg(r.code); show($('gError'), true); return; }
    var link = linkFor(r.data.code);
    $('gLink').value = link;
    $('gMail').href = 'mailto:?subject=' + encodeURIComponent('Some tokens for your next Eudaimonia pick') +
      '&body=' + encodeURIComponent(link);
    $('gCopy').textContent = 'Copy link';
    show($('gResult'), true);
    $('gLink').focus();
    $('gLink').select();
    $('gLabel').value = '';
    $('gNote').value = '';
    load();
  });

  $('gCopy').addEventListener('click', function () {
    var done = function () { $('gCopy').textContent = 'Copied'; };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText($('gLink').value).then(done, function () { $('gLink').select(); });
    } else { $('gLink').select(); }
  });

  // ── List ──────────────────────────────────────────────────────────────
  function row(g) {
    var el = document.createElement('div');
    el.className = 'gift';
    var label = document.createElement('div');
    label.className = 'gift-label';
    label.textContent = (g.label || 'No label') + ' · ' + g.tokens + ' tokens';
    var meta = document.createElement('div');
    meta.className = 'gift-meta';
    var state = document.createElement('span');
    state.className = 'gift-state';
    if (g.claimedAt) { state.textContent = 'Claimed ' + day(g.claimedAt); state.classList.add('claimed'); }
    else if (g.revokedAt) { state.textContent = 'Revoked'; state.classList.add('revoked'); }
    else state.textContent = 'Not claimed yet';
    meta.appendChild(document.createTextNode('Made ' + day(g.createdAt) + ' · link ending …' + g.hint + ' · '));
    meta.appendChild(state);
    el.appendChild(label);
    if (!g.claimedAt && !g.revokedAt) {
      var b = document.createElement('button');
      b.className = 'btn';
      b.type = 'button';
      b.textContent = 'Revoke';
      b.addEventListener('click', async function () {
        if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to revoke'; return; }
        b.disabled = true;
        var r = await call('revoke', { id: g.id });
        if (r.ok) load();
        else { b.disabled = false; listStatus(msg(r.code)); }
      });
      el.appendChild(b);
    }
    el.appendChild(meta);
    return el;
  }

  function listStatus(text) { $('listStatus').textContent = text || ''; show($('listStatus'), !!text); }

  async function load() {
    if (!key()) { listStatus('Enter the admin key to see your links.'); return; }
    listStatus('Loading…');
    var r = await call('list');
    if (!r.ok) { listStatus(msg(r.code)); return; }
    var list = $('gList');
    list.textContent = '';
    r.data.gifts.forEach(function (g) { list.appendChild(row(g)); });
    listStatus(r.data.gifts.length ? '' : 'No links yet.');
  }
  $('gRefresh').addEventListener('click', load);
  load();
})();
