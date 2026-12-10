// First-party window opened by a blog widget (embed/frame) to link it to
// this browser's Eudaimonia account. Opened as a top-level page, it can see
// the web app's storage, which the widget (a third-party frame) can't.
//
// On "Use my goals": turn sync on, push the goals to the account, then hand
// the widget the account's sign-in (userId + refresh token) by postMessage.
// targetOrigin is this origin, so only our own widget frame can receive it;
// a page on any other site that opened this window gets nothing. The nonce
// ties the answer to the widget that asked.
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var nonce = /^[a-f0-9]{16,64}$/.test(params.get('nonce') || '') ? params.get('nonce') : '';
  var host = String(params.get('host') || '').toLowerCase().replace(/^www\./, '').slice(0, 253);

  function $(id) { return document.getElementById(id); }
  function only(id) {
    ['ask', 'noGoals', 'done', 'orphan'].forEach(function (s) { $(s).hidden = s !== id; });
  }

  if (host && /^[a-z0-9.-]+$/.test(host)) {
    Array.prototype.forEach.call(document.querySelectorAll('.hostname'), function (n) { n.textContent = host; });
  }

  if (!nonce || !window.opener) { only('orphan'); return; }

  var goals = EudStore.get('moveToward', '');
  if (!goals || !EudStore.get('setupComplete', false)) { only('noGoals'); return; }

  $('goalsPreview').textContent = goals.length > 400 ? goals.slice(0, 400) + '…' : goals;
  only('ask');

  $('no').addEventListener('click', function () { window.close(); });

  $('yes').addEventListener('click', async function () {
    var btn = $('yes');
    var err = $('err');
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Linking…';

    var user = await EudApi.ensureAuthenticated();
    var r = user ? await EudApi.syncProfile(EudStore.getMany(['moveToward', 'moveAway', 'dailyHabits', 'productCategories'])) : { ok: false };
    var refreshToken = EudStore.get('refreshToken', '');
    if (!user || !r.ok || !refreshToken) {
      btn.disabled = false;
      btn.textContent = 'Use my goals';
      err.textContent = "I couldn't save your goals to your account just now. A VPN or content blocker is the usual cause. Nothing was changed.";
      err.hidden = false;
      return;
    }
    EudStore.set('syncGoals', true);

    try {
      window.opener.postMessage({ type: 'eudaimonia:link', nonce: nonce, userId: user.uid, refreshToken: refreshToken }, location.origin);
    } catch (e) {}
    only('done');
    setTimeout(function () { window.close(); }, 1500);
  });
})();
