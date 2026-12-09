/* Eudaimonia picks for your site.
 *
 * Paste where the picks should appear:
 *   <div data-eudaimonia-site="YOUR_SITE_ID"></div>
 *   <script src="https://eudaimonia-project.netlify.app/embed/widget.js" async></script>
 *
 * Optional attributes on the div:
 *   data-theme="light" | "dark"   (default: follows the visitor's system)
 *   data-size="compact" | "full"  (default compact: one pick, one line;
 *                                  full: up to 3 picks and the mission up front)
 *   data-picks="1".."4"           (default 1 compact, 3 full)
 *
 * What this script does, and all it does: replaces each such div with a
 * sandboxed iframe from eudaimonia-project.netlify.app and resizes it to fit.
 * It reads nothing from your page except its hostname (so clicks can be
 * credited to you), sets no cookies and loads nothing else.
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var ORIGIN = 'https://eudaimonia-project.netlify.app';
  try { if (script && script.src) ORIGIN = new URL(script.src).origin; } catch (e) {}

  var frames = [];

  function mount(div) {
    if (div.getAttribute('data-eudaimonia-mounted')) return;
    div.setAttribute('data-eudaimonia-mounted', '1');

    var q = new URLSearchParams();
    q.set('site', div.getAttribute('data-eudaimonia-site') || '');
    q.set('host', location.hostname);
    var theme = div.getAttribute('data-theme');
    if (theme === 'light' || theme === 'dark') q.set('theme', theme);
    var size = div.getAttribute('data-size');
    if (size === 'full') q.set('size', 'full');
    var n = div.getAttribute('data-picks');
    if (n) q.set('n', n);

    var f = document.createElement('iframe');
    f.src = ORIGIN + '/embed/frame/?' + q.toString();
    f.title = 'Eudaimonia picks';
    f.loading = 'lazy';
    // Scripts and its own storage, plus opening picks in a new tab. No access
    // to your page, no top-level navigation, no forms.
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
    f.style.cssText = 'display:block;width:100%;max-width:720px;height:150px;border:0;background:transparent;color-scheme:normal;';
    div.appendChild(f);
    frames.push(f);
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== ORIGIN || !e.data || e.data.type !== 'eudaimonia:height') return;
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow === e.source) {
        var h = Math.round(Number(e.data.height));
        if (h > 60 && h < 2000) frames[i].style.height = h + 'px';
        return;
      }
    }
  });

  function scan() {
    var divs = document.querySelectorAll('[data-eudaimonia-site]');
    for (var i = 0; i < divs.length; i++) mount(divs[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
  else scan();
})();
