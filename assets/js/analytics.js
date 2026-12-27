/* =====================================================================
   analytics.js: anonymous visit tracking for the storefront
   1. Settings and queue
   2. Sending (batched, sent even when the page closes)
   3. Visit and traffic source
   4. Time on page and time per section
   5. Link clicks
   6. Public tracking function (used by store.js and support.js)
   7. Start-up

   Records only: page visits, where visitors came from (referrer or
   utm_source), how long each section was on screen, and clicks.
   It does not store names, emails, IP addresses or cookies. Events go
   to the site_events table and only admins can read them.
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- 1. Settings and queue ---------- */
  var CONFIG = window.ASAEG_CONFIG || {};
  var FLUSH_MS = 10000;
  var MAX_BATCH = 50;
  var ALLOWED_KINDS = ['buy', 'checkout', 'support'];

  var queue = [];
  var pathName = location.pathname.slice(0, 300);
  var source = detectSource();
  var visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  var pageSeconds = 0;
  var reportedSeconds = 0;
  var sectionStart = new Map();

  function configured() {
    var text = String(CONFIG.supabaseUrl || '') + String(CONFIG.supabaseAnonKey || '');
    return Boolean(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey) && text.indexOf('YOUR-') === -1;
  }

  function push(kind, name, seconds) {
    if (!configured()) return;
    var label = String(name || 'unknown').replace(/\s+/g, ' ').trim().slice(0, 200) || 'unknown';
    queue.push({
      kind: kind,
      name: label,
      seconds: seconds == null ? null : Math.max(0, Math.min(86400, Math.round(seconds))),
      source: source,
      path: pathName
    });
    if (queue.length >= MAX_BATCH) flush();
  }

  /* ---------- 2. Sending ---------- */
  function sendBatch(batch) {
    try {
      fetch(CONFIG.supabaseUrl + '/rest/v1/site_events', {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.supabaseAnonKey,
          'Prefer': 'return=minimal'
        },
        body: JSON.stringify(batch)
      }).catch(function () { /* analytics must never break the store */ });
    } catch (err) {
      /* ignore */
    }
  }

  function flush() {
    if (!configured()) { queue.length = 0; return; }
    while (queue.length) sendBatch(queue.splice(0, MAX_BATCH));
  }

  /* ---------- 3. Visit and traffic source ---------- */
  function detectSource() {
    var utm = new URLSearchParams(location.search).get('utm_source');
    if (utm) return utm.trim().slice(0, 200) || 'direct';
    if (!document.referrer) return 'direct';
    try {
      var ref = new URL(document.referrer);
      return ref.hostname === location.hostname ? 'internal' : ref.hostname.slice(0, 200);
    } catch (err) {
      return 'direct';
    }
  }

  /* ---------- 4. Time on page and time per section ---------- */
  function pauseClock() {
    if (visibleSince) {
      pageSeconds += (Date.now() - visibleSince) / 1000;
      visibleSince = null;
    }
  }

  function sectionName(el) {
    if (el.id) return el.id;
    var labelId = el.getAttribute('aria-labelledby');
    var label = labelId && document.getElementById(labelId);
    return label ? label.textContent.trim().slice(0, 80) : 'section';
  }

  function closeSections() {
    var now = Date.now();
    sectionStart.forEach(function (started, el) {
      var seconds = (now - started) / 1000;
      if (seconds >= 1) push('section', sectionName(el), seconds);
    });
    sectionStart.clear();
  }

  function watchSections() {
    if (!('IntersectionObserver' in window)) return;
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        var el = entry.target;
        var visible = entry.isIntersecting && (entry.intersectionRatio >= 0.12 || entry.boundingClientRect.height > window.innerHeight * 0.75);
        if (visible) {
          if (!sectionStart.has(el)) sectionStart.set(el, Date.now());
        } else if (sectionStart.has(el)) {
          var seconds = (Date.now() - sectionStart.get(el)) / 1000;
          sectionStart.delete(el);
          if (seconds >= 1) push('section', sectionName(el), seconds);
        }
      });
    }, { threshold: [0, 0.12, 0.3] });
    document.querySelectorAll('main section').forEach(function (el) { observer.observe(el); });
  }

  // Called when the visitor leaves or hides the tab: records time and sends.
  function finishVisit() {
    pauseClock();
    closeSections();
    var delta = pageSeconds - reportedSeconds;
    if (delta >= 1) push('time', 'storefront', delta);
    reportedSeconds = pageSeconds;
    flush();
  }

  /* ---------- 5. Link clicks ---------- */
  function onClick(event) {
    var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!link) return;
    var text = (link.getAttribute('aria-label') || link.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    var href = link.getAttribute('href') || '';
    if (href.charAt(0) === '#') {
      push('link', 'menu | ' + (text || href));
      return;
    }
    // Phone and email links have no web host, so name them by type instead.
    var host = '';
    if (/^tel:/i.test(href)) host = 'phone';
    else if (/^mailto:/i.test(href)) host = 'email';
    else { try { host = new URL(link.href).hostname; } catch (err) { host = 'link'; } }
    push('link', host + ' | ' + (text || 'link'));
  }

  /* ---------- 6. Public tracking function ---------- */
  // Only the kinds listed in ALLOWED_KINDS can be sent from the page code.
  window.AsaegAnalytics = {
    track: function (kind, name) {
      if (ALLOWED_KINDS.indexOf(kind) === -1) return;
      push(kind, name, null);
    }
  };

  /* ---------- 7. Start-up ---------- */
  if (configured()) {
    push('view', 'storefront', null);
    watchSections();
    document.addEventListener('click', onClick, true);

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        finishVisit();
      } else if (!visibleSince) {
        visibleSince = Date.now();
      }
    });
    window.addEventListener('pagehide', finishVisit);
    setInterval(flush, FLUSH_MS);
  }
})();
