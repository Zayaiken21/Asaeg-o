/* =====================================================================
   spin-viewer.js — Production-Grade 360° Photo / Video Spin Turntable
   Smooth inertial drag scrubbing, touch/wheel zoom, angle labels,
   keyboard controls, progressive preloading, and unedited image fidelity.
   ===================================================================== */
(function () {
  'use strict';

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  function mountSpinViewer(container, options) {
    const opts = options || {};
    const frames = Array.isArray(opts.frames) ? opts.frames.filter((f) => f && f.url) : [];
    const loop = opts.spinMode !== 'pendulum';
    let index = 0;
    let playing = Boolean(opts.autoPlay && frames.length > 1 && !reduceMotion);
    let zoom = 1;
    let panX = 0;
    let panY = 0;
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragStartIdx = 0;
    let panStartX = 0;
    let panStartY = 0;
    let lastX = 0;
    let lastTime = 0;
    let velocity = 0;
    let momentumId = 0;
    let playTimer = null;
    let playDir = 1;
    let disposed = false;

    container.replaceChildren();
    if (!frames.length) {
      return { dispose() { container.replaceChildren(); }, getCurrentFrame() { return null; } };
    }

    const root = make('div', 'spin-root');
    root.tabIndex = 0;
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Interactive 360 degree product view');

    const viewport = make('div', 'spin-viewport');
    const img = make('img', 'spin-img');
    let imgRetried = false;
    img.addEventListener('error', () => {
      if (!imgRetried) {
        imgRetried = true;
        img.referrerPolicy = 'strict-origin-when-cross-origin';
        img.src = frames[index].url;
      }
    });
    img.referrerPolicy = 'no-referrer';
    img.src = frames[0].url;
    img.alt = (opts.title || 'Product') + (frames[0].label ? ' – ' + frames[0].label : '');
    img.draggable = false;
    img.decoding = 'async';
    viewport.appendChild(img);

    const badge = make('div', 'spin-badge', frames.length > 1 ? (loop ? '360° Spin · Drag to rotate' : 'Multi-Angle · Drag to view') : 'Original Photo');
    const anglePill = make('div', 'spin-angle');

    const progress = make('div', 'spin-progress');
    const progressFill = make('div', 'spin-progress-fill');
    progress.appendChild(progressFill);

    // Compact bottom control dock
    const dock = make('div', 'spin-dock');
    const playBtn = make('button', 'spin-btn', playing ? 'Pause' : 'Play');
    playBtn.type = 'button';
    playBtn.setAttribute('aria-label', 'Toggle automatic rotation');

    const prevBtn = make('button', 'spin-btn spin-icon-btn', '‹');
    prevBtn.type = 'button';
    prevBtn.setAttribute('aria-label', 'Previous angle');

    const scrubber = make('input', 'spin-range');
    scrubber.type = 'range';
    scrubber.min = '0';
    scrubber.max = String(Math.max(0, frames.length - 1));
    scrubber.value = '0';
    scrubber.setAttribute('aria-label', 'Scrub viewing angle');

    const nextBtn = make('button', 'spin-btn spin-icon-btn', '›');
    nextBtn.type = 'button';
    nextBtn.setAttribute('aria-label', 'Next angle');

    const zoomBtn = make('button', 'spin-btn', '2× Zoom');
    zoomBtn.type = 'button';
    zoomBtn.setAttribute('aria-pressed', 'false');

    const inspectBtn = make('button', 'spin-btn spin-btn-accent', 'Full photo');
    inspectBtn.type = 'button';

    if (frames.length > 1) {
      dock.append(playBtn, prevBtn, scrubber, nextBtn);
    }
    dock.append(zoomBtn);
    if (typeof opts.onInspect === 'function') dock.append(inspectBtn);

    root.append(viewport, badge, anglePill, progress, dock);
    container.appendChild(root);

    function applyTransform() {
      img.style.transform = `translate3d(${panX.toFixed(1)}px, ${panY.toFixed(1)}px, 0) scale(${zoom.toFixed(2)})`;
      viewport.classList.toggle('is-zoomed', zoom > 1.01);
      zoomBtn.textContent = zoom > 1.01 ? 'Reset zoom' : '2× Zoom';
      zoomBtn.setAttribute('aria-pressed', String(zoom > 1.01));
    }

    function normalizeIndex(raw) {
      const n = frames.length;
      if (n <= 1) return 0;
      if (loop) return ((raw % n) + n) % n;
      return Math.max(0, Math.min(n - 1, raw));
    }

    function showFrame(nextIdx) {
      const clean = normalizeIndex(nextIdx);
      index = clean;
      const f = frames[clean];
      if (img.src !== f.url) {
        imgRetried = false;
        img.referrerPolicy = 'no-referrer';
        img.src = f.url;
      }
      img.alt = (opts.title || 'Product') + (f.label ? ' – ' + f.label : '');
      scrubber.value = String(clean);
      if (frames.length > 1) {
        const deg = Math.round((clean / frames.length) * 360);
        anglePill.textContent = f.label ? f.label + ' · ' + (clean + 1) + '/' + frames.length : deg + '° · ' + (clean + 1) + '/' + frames.length;
      } else {
        anglePill.textContent = f.label || 'Original unedited photo';
      }
      if (typeof opts.onFrameChange === 'function') opts.onFrameChange(clean, f);
    }

    function setPlaying(next) {
      playing = Boolean(next && frames.length > 1);
      playBtn.textContent = playing ? 'Pause' : 'Play';
      clearInterval(playTimer);
      playTimer = null;
      if (playing && !disposed) {
        const interval = Math.max(55, Math.min(180, Math.round(3600 / Math.max(12, frames.length))));
        playTimer = setInterval(() => {
          if (dragging || disposed) return;
          if (!loop) {
            if (index >= frames.length - 1) playDir = -1;
            else if (index <= 0) playDir = 1;
            showFrame(index + playDir);
          } else {
            showFrame(index + 1);
          }
        }, interval);
      }
    }

    function cancelMomentum() {
      cancelAnimationFrame(momentumId);
      momentumId = 0;
    }

    function runMomentum() {
      cancelMomentum();
      let floatIdx = index;
      const step = () => {
        if (disposed || dragging || Math.abs(velocity) < 0.04) return;
        floatIdx += velocity;
        velocity *= 0.91;
        const target = Math.round(floatIdx);
        if (target !== index) {
          showFrame(target);
          if (!loop && (target <= 0 || target >= frames.length - 1)) {
            velocity = 0;
            return;
          }
        }
        momentumId = requestAnimationFrame(step);
      };
      momentumId = requestAnimationFrame(step);
    }

    // Progressive preload
    let loadedCount = 1;
    progressFill.style.width = Math.round((1 / frames.length) * 100) + '%';
    if (frames.length <= 1) {
      progress.hidden = true;
    } else {
      frames.slice(1).forEach((f) => {
        const pre = new Image();
        pre.referrerPolicy = 'no-referrer';
        const bump = () => {
          if (disposed) return;
          loadedCount++;
          const pct = Math.min(100, Math.round((loadedCount / frames.length) * 100));
          progressFill.style.width = pct + '%';
          if (loadedCount >= frames.length) {
            setTimeout(() => { if (!disposed) progress.hidden = true; }, 280);
          }
        };
        pre.onload = bump;
        pre.onerror = bump;
        pre.src = f.url;
      });
    }

    // Pointer drag (spin when 1×, pan when zoomed)
    viewport.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true;
      cancelMomentum();
      viewport.setPointerCapture(e.pointerId);
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      lastX = e.clientX;
      lastTime = performance.now();
      velocity = 0;
      dragStartIdx = index;
      panStartX = panX;
      panStartY = panY;
      if (playing && zoom <= 1.01) setPlaying(false);
    });

    viewport.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (zoom > 1.01) {
        const maxPanX = viewport.clientWidth * 0.45 * (zoom - 1);
        const maxPanY = viewport.clientHeight * 0.45 * (zoom - 1);
        panX = Math.max(-maxPanX, Math.min(maxPanX, panStartX + dx));
        panY = Math.max(-maxPanY, Math.min(maxPanY, panStartY + dy));
        applyTransform();
        return;
      }
      if (frames.length <= 1) return;
      const pxPerFrame = Math.max(5, Math.min(26, viewport.clientWidth / Math.max(frames.length, 12)));
      const deltaFrames = Math.round(-dx / pxPerFrame);
      const now = performance.now();
      const dt = Math.max(8, now - lastTime);
      velocity = (-(e.clientX - lastX) / pxPerFrame) * (16 / dt);
      lastX = e.clientX;
      lastTime = now;
      const next = dragStartIdx + deltaFrames;
      if (next !== index) showFrame(next);
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      if (zoom <= 1.01 && frames.length > 1 && Math.abs(velocity) > 0.14) {
        runMomentum();
      }
    };
    viewport.addEventListener('pointerup', endDrag);
    viewport.addEventListener('pointercancel', endDrag);

    viewport.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey && zoom <= 1.01 && frames.length > 1) return;
      e.preventDefault();
      zoom = Math.max(1, Math.min(2.6, zoom + (e.deltaY < 0 ? 0.25 : -0.25)));
      if (zoom <= 1.01) { panX = 0; panY = 0; }
      applyTransform();
    }, { passive: false });

    viewport.addEventListener('dblclick', () => {
      zoom = zoom > 1.01 ? 1 : 2.1;
      panX = 0;
      panY = 0;
      applyTransform();
    });

    // Controls
    playBtn.addEventListener('click', () => setPlaying(!playing));
    prevBtn.addEventListener('click', () => { setPlaying(false); showFrame(index - 1); });
    nextBtn.addEventListener('click', () => { setPlaying(false); showFrame(index + 1); });
    scrubber.addEventListener('input', () => { setPlaying(false); showFrame(Number(scrubber.value)); });
    zoomBtn.addEventListener('click', () => {
      zoom = zoom > 1.01 ? 1 : 2.1;
      panX = 0;
      panY = 0;
      applyTransform();
    });
    inspectBtn.addEventListener('click', () => {
      if (typeof opts.onInspect === 'function') opts.onInspect(frames[index], index);
    });

    root.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); setPlaying(false); showFrame(index - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setPlaying(false); showFrame(index + 1); }
      else if (e.key === ' ') { e.preventDefault(); setPlaying(!playing); }
    });

    showFrame(0);
    applyTransform();
    if (playing) setPlaying(true);

    return {
      setFrame: showFrame,
      getCurrentFrame: () => frames[index],
      dispose() {
        disposed = true;
        clearInterval(playTimer);
        cancelMomentum();
        container.replaceChildren();
      }
    };
  }

  window.AsaegSpinViewer = { mountSpinViewer };
})();
