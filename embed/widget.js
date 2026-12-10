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
 *   data-context="off"            (don't match picks to this page's text)
 *
 * What this script does, and all it does: replaces each such div with a
 * sandboxed iframe from eudaimonia-project.netlify.app and resizes it to fit.
 * It reads your page's hostname (so clicks can be credited to you) and, unless
 * data-context="off", picks out up to 20 frequent words from the page's title,
 * description, headings and paragraphs. Those words go only to the widget
 * frame in the reader's own browser, which uses them to choose a pick for a
 * reader who hasn't given any goals. They are never sent to a server. It sets
 * no cookies and loads nothing else.
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var ORIGIN = 'https://eudaimonia-project.netlify.app';
  try { if (script && script.src) ORIGIN = new URL(script.src).origin; } catch (e) {}

  var frames = [];

  // ── Page context: a few frequent words, computed once, kept in-browser ──
  var STOP = ('about above after again against also among another around back because been before being below ' +
    'between both cannot could does doing done down during each either every from further have having here ' +
    'into itself just like made make many more most much must never only other ours over same shall should ' +
    'since some still such than that their theirs them then there these they thing things this those though ' +
    'through under until upon very want well were what when where which while will with within without would ' +
    'year years your yours yourself really even ever first last next post posts read comments comment reply ' +
    'share http https www.').split(' ');
  var stop = {};
  for (var si = 0; si < STOP.length; si++) stop[STOP[si]] = true;
  var cachedWords = null;

  function pageWords() {
    if (cachedWords) return cachedWords;
    var counts = {};
    function add(text, weight) {
      var m = String(text || '').toLowerCase().match(/[a-z\u00e0-\u024f]{4,}/g);
      if (!m) return;
      for (var i = 0; i < m.length; i++) {
        if (!stop[m[i]]) counts[m[i]] = (counts[m[i]] || 0) + weight;
      }
    }
    function meta(name) {
      var el = document.querySelector('meta[name="' + name + '"], meta[property="og:' + name + '"]');
      return el ? el.getAttribute('content') : '';
    }
    add(document.title, 3);
    add(meta('description'), 3);
    add(meta('keywords'), 3);
    var root = document.querySelector('article') || document.querySelector('main') || document.body;
    var heads = root.querySelectorAll('h1, h2, h3');
    for (var h = 0; h < heads.length && h < 30; h++) add(heads[h].textContent, 2);
    var paras = root.querySelectorAll('p, li');
    var budget = 8000;
    for (var p = 0; p < paras.length && budget > 0; p++) {
      if (paras[p].closest && paras[p].closest('[data-eudaimonia-site]')) continue;
      var t = paras[p].textContent || '';
      add(t.slice(0, budget), 1);
      budget -= t.length;
    }
    cachedWords = Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a]; })
      .slice(0, 20);
    return cachedWords;
  }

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
    f.setAttribute('data-context', div.getAttribute('data-context') === 'off' ? 'off' : 'on');
    f.style.cssText = 'display:block;width:100%;max-width:720px;height:150px;border:0;background:transparent;color-scheme:normal;';
    div.appendChild(f);
    frames.push(f);
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== ORIGIN || !e.data) return;
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow !== e.source) continue;
      if (e.data.type === 'eudaimonia:height') {
        var h = Math.round(Number(e.data.height));
        if (h > 60 && h < 2000) frames[i].style.height = h + 'px';
      } else if (e.data.type === 'eudaimonia:ready') {
        var words = [];
        if (frames[i].getAttribute('data-context') !== 'off') {
          try { words = pageWords(); } catch (err) { words = []; }
        }
        e.source.postMessage({ type: 'eudaimonia:context', words: words }, ORIGIN);
      }
      return;
    }
  });

  function scan() {
    var divs = document.querySelectorAll('[data-eudaimonia-site]');
    for (var i = 0; i < divs.length; i++) mount(divs[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
  else scan();
})();
