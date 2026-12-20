/* =====================================================================
   resin.js: the resin pour under the logo
   1. Setup
   2. Scroll mapping (pour length follows the visitor's scroll)
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- 1. Setup ---------- */
  var root = document.getElementById('resin');
  if (!root) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.hidden = true;
    return;
  }
  var HEADER_PX = 64;
  var queued = false;

  /* ---------- 2. Scroll mapping ---------- */
  function update() {
    queued = false;
    var room = Math.max(0, window.innerHeight - HEADER_PX);
    var flow = Math.min(window.scrollY * 0.8, room);
    root.style.setProperty('--flow', Math.round(flow));
  }

  function schedule() {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(update);
  }

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  update();
})();
