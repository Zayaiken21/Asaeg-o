/* =====================================================================
   resin.js: refined horizontal liquid meniscus rail along header seam
   Replaces the intrusive vertical falling stream with a sleek, zero-
   overlap scroll progress rail docked directly on the bottom lip of
   the sticky header.
   ===================================================================== */
(function () {
  'use strict';

  var root = document.getElementById('resin');
  var header = document.querySelector('.site-header');
  if (!root || !header) return;

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.hidden = true;
    return;
  }

  var currentProgress = 0;
  var targetProgress = 0;
  var rafId = null;

  function syncTop() {
    var hRect = header.getBoundingClientRect();
    root.style.setProperty('--resin-top', Math.max(0, hRect.bottom - 1).toFixed(1) + 'px');
  }

  function computeTarget() {
    var scrollMax = document.documentElement.scrollHeight - window.innerHeight;
    if (scrollMax <= 8) {
      targetProgress = 0;
      return;
    }
    targetProgress = Math.min(1, Math.max(0, window.scrollY / scrollMax));
  }

  function tick() {
    var diff = targetProgress - currentProgress;
    if (Math.abs(diff) < 0.001) {
      currentProgress = targetProgress;
      rafId = null;
    } else {
      currentProgress += diff * 0.18;
      rafId = window.requestAnimationFrame(tick);
    }
    root.style.setProperty('--progress', currentProgress.toFixed(4));
    root.dataset.active = currentProgress > 0.004 ? 'true' : 'false';
  }

  function schedule() {
    syncTop();
    computeTarget();
    if (!rafId) rafId = window.requestAnimationFrame(tick);
  }

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('load', schedule);
  schedule();
})();
