/* =====================================================================
   resin.js: sculpted liquid stream anchored beneath the brand "A" mark
   Follows the exact screen X coordinate of .brand-mark so it aligns on
   every viewport size (mobile, tablet, desktop, ultrawide).
   ===================================================================== */
(function () {
  'use strict';

  var root = document.getElementById('resin');
  var mark = document.querySelector('.brand-mark');
  var header = document.querySelector('.site-header');
  var footer = document.querySelector('.site-footer');
  if (!root || !mark) return;

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.hidden = true;
    return;
  }

  var currentFlow = 0;
  var targetFlow = 0;
  var rafId = null;

  function alignToLogo() {
    var rect = mark.getBoundingClientRect();
    var hRect = header ? header.getBoundingClientRect() : { bottom: 60 };
    var centerX = rect.left + rect.width * 0.5;
    var topY = Math.max(0, hRect.bottom - 2);
    root.style.setProperty('--resin-x', centerX.toFixed(1) + 'px');
    root.style.setProperty('--resin-top', topY.toFixed(1) + 'px');
  }

  function computeTarget() {
    var hRect = header ? header.getBoundingClientRect() : { bottom: 60 };
    var topY = Math.max(0, hRect.bottom - 2);
    var docHeight = document.documentElement.scrollHeight - window.innerHeight;
    var progress = docHeight > 0 ? Math.min(1, Math.max(0, window.scrollY / docHeight)) : 0;
    var maxRoom = Math.max(0, window.innerHeight - topY - 28);

    // Pull gently away before hitting the bottom edge of the footer
    if (footer) {
      var fRect = footer.getBoundingClientRect();
      if (fRect.top < window.innerHeight) {
        maxRoom = Math.max(0, Math.min(maxRoom, fRect.top - topY - 8));
      }
    }

    // Subtle responsive pour length: starts emerging after a slight scroll
    var scrollDriven = Math.min(maxRoom, window.scrollY * 0.52);
    targetFlow = window.scrollY < 16 ? 0 : Math.max(0, scrollDriven);
    root.style.setProperty('--progress', progress.toFixed(3));
  }

  function tick() {
    var diff = targetFlow - currentFlow;
    if (Math.abs(diff) < 0.35) {
      currentFlow = targetFlow;
      rafId = null;
    } else {
      currentFlow += diff * 0.16;
      rafId = window.requestAnimationFrame(tick);
    }
    root.style.setProperty('--flow', currentFlow.toFixed(1));
    root.dataset.active = currentFlow > 4 ? 'true' : 'false';
  }

  function schedule() {
    alignToLogo();
    computeTarget();
    if (!rafId) rafId = window.requestAnimationFrame(tick);
  }

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('load', schedule);
  schedule();
})();
