/* =====================================================================
   promos.js — Home Screen App Install (5% Direct Off ONLY inside actual
   installed Home Screen web app), Animated iOS/Android Install Clip,
   Partner Newsletter (15% Off Partner Stores), Service Worker & 7s Popup
   ===================================================================== */
(function () {
  'use strict';

  var STORAGE_LEGACY_INSTALLED = 'asaeg_homescreen_installed';
  var STORAGE_HOME5_USED = 'asaeg_home5_used_v1';
  var STORAGE_NEWSLETTER = 'asaeg_newsletter_joined';
  var STORAGE_NEWSLETTER_EMAIL = 'asaeg_newsletter_email';
  var SESSION_POPUP_SEEN = 'asaeg_promo_popup_closed';
  var SIGNUP_MARKER = '[NEWSLETTER_SIGNUP]';

  var deferredPrompt = null;
  var cfg = {
    homeScreenEnabled: true,
    homeScreenPercent: 5,
    homeScreenCode: 'HOME5',
    partnerEnabled: true,
    partnerPercent: 15,
    partnerCode: '',
    popupEnabled: true,
    popupSeconds: 7
  };
  var getClientFn = null;
  var popupEl = null;
  var popupRaf = null;
  var popupPaused = false;
  var popupElapsed = 0;
  var popupLastTick = 0;
  var popupOpen = false;
  var installGuideDlg = null;
  var clipTimer = null;
  var clipStep = 0;
  var clipPlatform = 'ios';

  function $(id) { return document.getElementById(id); }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, String(attrs[k])); });
    return node;
  }

  function safeGet(storage, key) {
    try { return storage.getItem(key); } catch (_) { return null; }
  }
  function safeSet(storage, key, val) {
    try { storage.setItem(key, val); } catch (_) {}
  }
  function safeRemove(storage, key) {
    try { storage.removeItem(key); } catch (_) {}
  }

  /* Strict check: TRUE ONLY when launched inside the actual Home Screen web app */
  function isRunningInHomeScreenApp() {
    var dmStandalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    var dmFullscreen = window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches;
    var iosStandalone = window.navigator.standalone === true;
    return Boolean(dmStandalone || dmFullscreen || iosStandalone);
  }

  function isIOS() {
    var ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isAndroid() {
    return /Android/i.test(navigator.userAgent || '');
  }

  function isHomeScreenRewardUsed() {
    return safeGet(localStorage, STORAGE_HOME5_USED) === '1';
  }

  function markHomeScreenRewardUsed() {
    safeSet(localStorage, STORAGE_HOME5_USED, '1');
    emitChange();
  }

  function isHomeScreenActive() {
    if (!cfg.homeScreenEnabled) return false;
    if (isHomeScreenRewardUsed()) return false;
    return isRunningInHomeScreenApp();
  }

  function isNewsletterJoined() {
    return safeGet(localStorage, STORAGE_NEWSLETTER) === '1';
  }

  function getDirectDiscountPercent() {
    if (!isHomeScreenActive()) return 0;
    var n = Number(cfg.homeScreenPercent);
    return Number.isFinite(n) && n > 0 && n <= 50 ? n : 5;
  }

  function getPartnerDiscountPercent() {
    var n = Number(cfg.partnerPercent);
    return Number.isFinite(n) && n > 0 && n <= 50 ? n : 15;
  }

  function getHomeScreenCode() {
    var c = String(cfg.homeScreenCode || '').trim();
    return c || 'HOME5';
  }

  function discountedPrice(price) {
    var base = Number(price) || 0;
    var pct = getDirectDiscountPercent();
    if (!pct) return base;
    return Math.max(0.01, Math.round(base * (1 - pct / 100) * 100) / 100);
  }

  function emitChange() {
    document.dispatchEvent(new CustomEvent('asaeg:promo-change', {
      detail: {
        homeScreenActive: isHomeScreenActive(),
        percent: getDirectDiscountPercent(),
        code: getHomeScreenCode(),
        newsletterJoined: isNewsletterJoined()
      }
    }));
    syncInstallButtons();
    syncStickyInstallVisibility();
    syncNewsletterSection();
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { scope: './' })
        .then(function (reg) { if (reg && reg.update) reg.update().catch(function () {}); })
        .catch(function () {});
    });
  }

  function bindInstallEvents() {
    // Clear any legacy localStorage flag so 5% is strictly app-mode only
    safeRemove(localStorage, STORAGE_LEGACY_INSTALLED);

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      syncInstallButtons();
    });

    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', 'pwa installed');
      showInstalledOpenAppToast();
      emitChange();
    });

    if (window.matchMedia) {
      var mq = window.matchMedia('(display-mode: standalone)');
      var onChange = function (ev) {
        if (ev.matches) emitChange();
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
    }
  }

  function syncInstallButtons() {
    var inApp = isRunningInHomeScreenApp();
    var used = isHomeScreenRewardUsed();
    var pct = Number(cfg.homeScreenPercent) || 5;

    var headerBtn = $('installAppBtn');
    if (headerBtn) {
      if (inApp || used || !cfg.homeScreenEnabled) {
        headerBtn.hidden = true;
      } else {
        headerBtn.hidden = false;
        headerBtn.textContent = 'Save ' + pct + '%';
        headerBtn.setAttribute('aria-label', 'Add Asaeg-o to your home screen to get ' + pct + '% off your first in-app order');
      }
    }

    var footerBtn = $('footerInstallBtn');
    if (footerBtn) {
      if (inApp || used || !cfg.homeScreenEnabled) {
        footerBtn.hidden = true;
      } else {
        footerBtn.hidden = false;
        footerBtn.textContent = 'Add to Home Screen — ' + pct + '% off first order';
      }
    }
  }

  /* Brief non-blocking notice after Android/Chrome native install completes */
  function showInstalledOpenAppToast() {
    var pct = Number(cfg.homeScreenPercent) || 5;
    var existing = $('pwaInstalledNotice');
    if (existing) existing.remove();

    var notice = make('div', 'pwa-installed-notice');
    notice.id = 'pwaInstalledNotice';
    notice.setAttribute('role', 'status');
    var icon = make('img', 'pwa-notice-icon');
    icon.src = 'assets/icons/apple-touch-icon.png';
    icon.alt = '';
    icon.width = 36;
    icon.height = 36;
    var copy = make('div', 'pwa-notice-copy');
    copy.append(
      make('strong', '', 'App added to your Home Screen'),
      make('span', '', 'Open Asaeg-o from the new icon to unlock your ' + pct + '% direct-store discount automatically.')
    );
    var close = make('button', 'pp-close', '\u00d7');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss notice');
    close.addEventListener('click', function () { notice.remove(); });
    notice.append(icon, copy, close);
    document.body.appendChild(notice);
    setTimeout(function () { if (notice.isConnected) notice.remove(); }, 9000);
  }

  /* ================= ANIMATED SHORT WALKTHROUGH CLIP (iPhone / Android) ================= */
  function buildShareIconSvg() {
    var svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.appendChild(svgEl('path', { d: 'M12 3v12M8 7l4-4 4 4', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }));
    svg.appendChild(svgEl('path', { d: 'M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }));
    return svg;
  }

  function buildMoreDotsSvg() {
    var svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.appendChild(svgEl('circle', { cx: '12', cy: '5', r: '1.9', fill: 'currentColor' }));
    svg.appendChild(svgEl('circle', { cx: '12', cy: '12', r: '1.9', fill: 'currentColor' }));
    svg.appendChild(svgEl('circle', { cx: '12', cy: '19', r: '1.9', fill: 'currentColor' }));
    return svg;
  }

  function buildPhoneClip(platform, pct) {
    var frame = make('div', 'ig-phone');
    frame.setAttribute('data-platform', platform);
    frame.setAttribute('data-step', String(clipStep));

    var notch = make('span', 'ig-notch');
    notch.setAttribute('aria-hidden', 'true');

    var screen = make('div', 'ig-screen');

    // Top mini storefront preview inside the phone
    var appHeader = make('div', 'ig-mini-top');
    appHeader.appendChild(make('span', 'ig-mini-brand', 'Asaeg-o'));
    var menuBtn = make('span', 'ig-mini-menu');
    if (platform === 'android') {
      menuBtn.appendChild(buildMoreDotsSvg());
      menuBtn.appendChild(make('span', 'ig-tap-ring'));
    }
    appHeader.appendChild(menuBtn);

    var miniBody = make('div', 'ig-mini-body');
    miniBody.append(
      make('span', 'ig-mini-line lg'),
      make('span', 'ig-mini-line md'),
      make('div', 'ig-mini-card')
    );

    // Bottom browser toolbar (Safari bar on iPhone)
    var safariBar = make('div', 'ig-safari-bar');
    if (platform === 'ios') {
      safariBar.appendChild(make('span', 'ig-bar-glyph', '‹'));
      safariBar.appendChild(make('span', 'ig-bar-glyph', '›'));
      var shareBtn = make('span', 'ig-share-btn');
      shareBtn.appendChild(buildShareIconSvg());
      shareBtn.appendChild(make('span', 'ig-tap-ring'));
      safariBar.appendChild(shareBtn);
      safariBar.appendChild(make('span', 'ig-bar-glyph', '□'));
    }

    // Slide-up sheet (Step 2)
    var sheet = make('div', 'ig-sheet');
    var sheetHandle = make('span', 'ig-sheet-handle');
    var sheetTitle = make('div', 'ig-sheet-head');
    var sIcon = make('img', 'ig-sheet-icon');
    sIcon.src = 'assets/icons/apple-touch-icon.png';
    sIcon.alt = '';
    sIcon.width = 22;
    sIcon.height = 22;
    sIcon.loading = 'eager';
    sIcon.decoding = 'async';
    sIcon.addEventListener('error', function () { sIcon.src = 'assets/icons/icon.svg'; }, { once: true });
    sheetTitle.append(sIcon, make('span', '', 'Asaeg-o Store'));

    var targetRow = make('div', 'ig-sheet-row is-target');
    var plusBox = make('span', 'ig-plus-box', '+');
    var rowLabel = make('span', '', platform === 'ios' ? 'Add to Home Screen' : 'Install app');
    targetRow.append(plusBox, rowLabel, make('span', 'ig-tap-ring row-ring'));

    var otherRow = make('div', 'ig-sheet-row');
    otherRow.append(make('span', 'ig-dot-box'), make('span', 'ig-mini-line sm'));

    sheet.append(sheetHandle, sheetTitle, otherRow, targetRow);

    // Home Screen landing view (Step 3)
    var homeScreen = make('div', 'ig-homescreen');
    var grid = make('div', 'ig-icon-grid');
    for (var i = 0; i < 6; i++) {
      if (i === 4) {
        var tile = make('div', 'ig-app-tile is-asaeg');
        var appImg = make('img');
        appImg.src = 'assets/icons/apple-touch-icon.png';
        appImg.alt = 'Asaeg-o Home Screen icon';
        appImg.width = 40;
        appImg.height = 40;
        appImg.loading = 'eager';
        appImg.decoding = 'async';
        appImg.addEventListener('error', function () { appImg.src = 'assets/icons/icon.svg'; }, { once: true });
        tile.append(appImg, make('span', '', 'Asaeg-o'), make('span', 'ig-tap-ring icon-ring'));
        grid.appendChild(tile);
      } else {
        var ghost = make('div', 'ig-app-tile is-ghost');
        ghost.append(make('span', 'ig-ghost-sq'), make('span', 'ig-ghost-lbl'));
        grid.appendChild(ghost);
      }
    }
    var badge = make('div', 'ig-home-badge', 'Open from icon · ' + pct + '% off');
    homeScreen.append(grid, badge);

    screen.append(appHeader, miniBody, safariBar, sheet, homeScreen);
    frame.append(notch, screen);
    return frame;
  }

  function stepTextFor(platform, step, pct) {
    if (platform === 'ios') {
      if (step === 0) return { tag: 'Step 1 of 3', title: 'Tap the Share button', desc: 'Find the Share icon at the bottom of Safari.' };
      if (step === 1) return { tag: 'Step 2 of 3', title: 'Tap “Add to Home Screen”', desc: 'Scroll down the sheet, choose “Add to Home Screen”, then tap Add.' };
      return { tag: 'Step 3 of 3', title: 'Open from your new icon', desc: 'Launch Asaeg-o from the home screen app — your ' + pct + '% direct discount applies automatically.' };
    }
    if (step === 0) return { tag: 'Step 1 of 3', title: 'Tap the menu (⋮) button', desc: 'Open the top-right browser menu in Chrome.' };
    if (step === 1) return { tag: 'Step 2 of 3', title: 'Tap “Install app” or “Add to Home screen”', desc: 'Confirm to place the Asaeg-o icon on your phone.' };
    return { tag: 'Step 3 of 3', title: 'Open from your new icon', desc: 'Launch Asaeg-o from the home screen app — your ' + pct + '% direct discount applies automatically.' };
  }

  function stopClipLoop() {
    if (clipTimer) {
      clearInterval(clipTimer);
      clipTimer = null;
    }
  }

  function renderGuideContent() {
    if (!installGuideDlg) return;
    var pct = Number(cfg.homeScreenPercent) || 5;
    var box = installGuideDlg.querySelector('.ig-content');
    if (!box) return;

    var tabs = box.querySelectorAll('.ig-plat-btn');
    tabs.forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.platform === clipPlatform));
    });

    var stage = box.querySelector('.ig-clip-stage');
    if (stage) {
      var phone = stage.querySelector('.ig-phone');
      if (!phone || phone.getAttribute('data-platform') !== clipPlatform) {
        stage.replaceChildren(buildPhoneClip(clipPlatform, pct));
      } else {
        phone.setAttribute('data-step', String(clipStep));
      }
    }

    var info = stepTextFor(clipPlatform, clipStep, pct);
    var tagEl = box.querySelector('.ig-step-tag');
    var titleEl = box.querySelector('.ig-step-title');
    var descEl = box.querySelector('.ig-step-desc');
    if (tagEl) tagEl.textContent = info.tag;
    if (titleEl) titleEl.textContent = info.title;
    if (descEl) descEl.textContent = info.desc;

    var dots = box.querySelectorAll('.ig-dot');
    dots.forEach(function (d, i) {
      d.setAttribute('aria-selected', String(i === clipStep));
    });
  }

  function startClipLoop() {
    stopClipLoop();
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    clipTimer = setInterval(function () {
      if (!installGuideDlg || !installGuideDlg.open) {
        stopClipLoop();
        return;
      }
      clipStep = (clipStep + 1) % 3;
      renderGuideContent();
    }, 2600);
  }

  function ensureInstallGuide(initialPlatform) {
    clipPlatform = initialPlatform || (isAndroid() ? 'android' : 'ios');
    clipStep = 0;

    if (installGuideDlg) {
      renderGuideContent();
      return installGuideDlg;
    }

    var pct = Number(cfg.homeScreenPercent) || 5;
    var dlg = make('dialog', 'install-guide-dlg');
    dlg.id = 'installGuideDlg';
    dlg.setAttribute('aria-labelledby', 'installGuideTitle');

    var closeBtn = make('button', 'dlg-close', '\u00d7');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close install guide');
    closeBtn.addEventListener('click', function () { dlg.close(); });

    var box = make('div', 'install-guide-box ig-content');

    var heading = make('h2', '', 'Add Asaeg-o to get ' + pct + '% off');
    heading.id = 'installGuideTitle';
    var lead = make('p', 'install-guide-lead',
      'Your ' + pct + '% direct-store discount activates automatically only when opened from your Home Screen icon. Partner stores are excluded.');

    // Platform toggle (iPhone / Android)
    var platRow = make('div', 'ig-plat-row');
    [['ios', 'iPhone / iPad'], ['android', 'Android']].forEach(function (pair) {
      var b = make('button', 'ig-plat-btn', pair[1]);
      b.type = 'button';
      b.dataset.platform = pair[0];
      b.setAttribute('aria-pressed', String(clipPlatform === pair[0]));
      b.addEventListener('click', function () {
        clipPlatform = pair[0];
        clipStep = 0;
        renderGuideContent();
        startClipLoop();
      });
      platRow.appendChild(b);
    });

    // Animated clip stage
    var clipStage = make('div', 'ig-clip-stage');
    clipStage.setAttribute('aria-label', 'Animated step-by-step installation guide');

    // Step caption
    var caption = make('div', 'ig-caption');
    caption.append(
      make('span', 'ig-step-tag', ''),
      make('strong', 'ig-step-title', ''),
      make('p', 'ig-step-desc', '')
    );

    // Step selector dots
    var dotsRow = make('div', 'ig-dots');
    dotsRow.setAttribute('role', 'tablist');
    dotsRow.setAttribute('aria-label', 'Walkthrough steps');
    ['1', '2', '3'].forEach(function (label, idx) {
      var d = make('button', 'ig-dot', 'Step ' + label);
      d.type = 'button';
      d.setAttribute('role', 'tab');
      d.setAttribute('aria-selected', String(idx === 0));
      d.addEventListener('click', function () {
        clipStep = idx;
        renderGuideContent();
        startClipLoop();
      });
      dotsRow.appendChild(d);
    });

    var note = make('p', 'install-guide-note',
      'Opened in a regular browser tab? The ' + pct + '% discount will not show until you launch from the new Home Screen icon.');

    box.append(heading, lead, platRow, clipStage, caption, dotsRow, note);
    dlg.append(closeBtn, box);
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', stopClipLoop);

    document.body.appendChild(dlg);
    installGuideDlg = dlg;
    renderGuideContent();
    return dlg;
  }

  async function triggerInstall() {
    if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', 'pwa install clicked');

    // Android / Chromium automatic native install prompt
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        var res = await deferredPrompt.userChoice;
        deferredPrompt = null;
        if (res && res.outcome === 'accepted') {
          showInstalledOpenAppToast();
        }
        return;
      } catch (_) {}
    }

    // iPhone / iPad animated short clip (or Android manual fallback if native prompt unavailable)
    var targetPlatform = isIOS() ? 'ios' : (isAndroid() ? 'android' : 'ios');
    var dlg = ensureInstallGuide(targetPlatform);
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
    startClipLoop();
  }

  /* ================= 15% PARTNER NEWSLETTER SIGNUP ================= */
  function buildUnlockedBox(pct) {
    var box = make('div', 'promo-unlocked');
    var code = String(cfg.partnerCode || '').trim();
    if (code) {
      box.appendChild(make('p', 'promo-unlocked-title', 'Your ' + pct + '% partner store code is unlocked'));
      var row = make('div', 'promo-code-row');
      row.appendChild(make('code', 'promo-code-val', code));
      var copyBtn = make('button', 'btn btn-secondary promo-copy-btn', 'Copy code');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).then(function () {
            copyBtn.textContent = 'Copied';
            setTimeout(function () { if (copyBtn.isConnected) copyBtn.textContent = 'Copy code'; }, 1800);
          }).catch(function () {});
        }
      });
      row.appendChild(copyBtn);
      box.appendChild(row);
      box.appendChild(make('p', 'promo-unlocked-note', 'Valid across our partner stores (eBay, Amazon, Walmart) when available. Saved to this device.'));
    } else {
      box.appendChild(make('p', 'promo-unlocked-title', 'You’re on the list for ' + pct + '% off partner stores'));
      box.appendChild(make('p', 'promo-unlocked-note', 'We’ll email your personal ' + pct + '% promo code shortly. Keep an eye on your inbox.'));
    }
    return box;
  }

  async function submitNewsletter(email, name, honeypot, source) {
    if (honeypot) return { ok: true };
    var cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return { ok: false, error: 'Please enter a valid email address.' };
    }
    var cleanName = String(name || '').trim().slice(0, 120) || 'Newsletter Subscriber';
    var pct = getPartnerDiscountPercent();
    var payload = {
      name: cleanName,
      email: cleanEmail.slice(0, 200),
      message: SIGNUP_MARKER + ' ' + pct + '% partner store promo requested | Source: ' + source,
      page_url: String(location.href || '').slice(0, 500),
      forward_email: true
    };

    try {
      var client = getClientFn ? await getClientFn() : null;
      if (!client) return { ok: false, error: 'Unable to save right now. Please try again in a moment.' };
      var res = await client.from('support_messages').insert(payload);
      if (res.error) return { ok: false, error: 'Could not save your signup. Please try again.' };
      safeSet(localStorage, STORAGE_NEWSLETTER, '1');
      safeSet(localStorage, STORAGE_NEWSLETTER_EMAIL, cleanEmail);
      if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', 'newsletter signup | ' + source);
      emitChange();
      return { ok: true };
    } catch (_) {
      return { ok: false, error: 'Network error. Please try again.' };
    }
  }

  function syncNewsletterSection() {
    var slot = $('newsletterFormSlot');
    if (!slot) return;
    var pct = getPartnerDiscountPercent();
    if (isNewsletterJoined()) {
      slot.replaceChildren(buildUnlockedBox(pct));
      return;
    }
    if (slot.querySelector('form')) return;

    var form = make('form', 'nl-form');
    form.noValidate = true;

    var emailWrap = make('div', 'nl-field');
    var emailLbl = make('label', 'sr-only', 'Email address');
    emailLbl.htmlFor = 'nlEmail';
    var emailInput = make('input', 'nl-input');
    emailInput.id = 'nlEmail';
    emailInput.type = 'email';
    emailInput.required = true;
    emailInput.autocomplete = 'email';
    emailInput.placeholder = 'Enter your email for ' + pct + '% off partner stores';
    emailWrap.append(emailLbl, emailInput);

    var hp = make('input', 'hp');
    hp.type = 'text';
    hp.tabIndex = -1;
    hp.autocomplete = 'off';
    hp.setAttribute('aria-hidden', 'true');

    var btn = make('button', 'btn btn-primary nl-submit', 'Unlock ' + pct + '% off');
    btn.type = 'submit';

    var status = make('p', 'nl-status');
    status.setAttribute('role', 'status');

    form.append(emailWrap, hp, btn);
    slot.replaceChildren(form, status);

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      btn.disabled = true;
      btn.textContent = 'Joining...';
      status.textContent = '';
      status.classList.remove('err');
      var res = await submitNewsletter(emailInput.value, '', hp.value, 'footer');
      if (!res.ok) {
        status.textContent = res.error;
        status.classList.add('err');
        btn.disabled = false;
        btn.textContent = 'Unlock ' + pct + '% off';
      }
    });
  }

  /* ================= 7-SECOND AUTO-CLOSING POPUP ================= */
  function stopPopupTimer() {
    if (popupRaf) {
      cancelAnimationFrame(popupRaf);
      popupRaf = null;
    }
  }

  function closePopup(markSession) {
    stopPopupTimer();
    popupOpen = false;
    if (markSession) safeSet(sessionStorage, SESSION_POPUP_SEEN, '1');
    if (popupEl) {
      popupEl.classList.remove('is-open');
      setTimeout(function () {
        if (popupEl && !popupOpen) popupEl.hidden = true;
      }, 240);
    }
  }

  var popupHoldForever = false;

  function pausePopupTimer(holdForever) {
    if (holdForever) popupHoldForever = true;
    popupPaused = true;
    var bar = popupEl && popupEl.querySelector('.pp-progress-fill');
    if (bar) bar.classList.add('is-paused');
  }

  function resumePopupTimer() {
    if (popupHoldForever) return;
    popupPaused = false;
    popupLastTick = 0;
    var bar = popupEl && popupEl.querySelector('.pp-progress-fill');
    if (bar) bar.classList.remove('is-paused');
  }

  function tickPopupTimer(ts) {
    if (!popupOpen) return;
    var durationMs = Math.max(3, Number(cfg.popupSeconds) || 7) * 1000;
    if (!popupLastTick) popupLastTick = ts;
    var dt = ts - popupLastTick;
    popupLastTick = ts;

    if (!popupPaused) {
      popupElapsed += dt;
      var remaining = Math.max(0, durationMs - popupElapsed);
      var pct = (remaining / durationMs) * 100;
      var bar = popupEl && popupEl.querySelector('.pp-progress-fill');
      var txt = popupEl && popupEl.querySelector('.pp-timer-text');
      if (bar) bar.style.width = pct.toFixed(2) + '%';
      if (txt) txt.textContent = Math.ceil(remaining / 1000) + 's';
      if (remaining <= 0) {
        closePopup(true);
        return;
      }
    }
    popupRaf = requestAnimationFrame(tickPopupTimer);
  }

  function buildPopup() {
    if (popupEl) return popupEl;
    var directPct = Number(cfg.homeScreenPercent) || 5;
    var partnerPct = getPartnerDiscountPercent();
    var seconds = Math.max(3, Number(cfg.popupSeconds) || 7);

    var wrap = make('aside', 'promo-popup');
    wrap.id = 'promoPopup';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-labelledby', 'ppTitle');
    wrap.setAttribute('aria-modal', 'false');
    wrap.hidden = true;

    var progress = make('div', 'pp-progress');
    var fill = make('div', 'pp-progress-fill');
    fill.style.width = '100%';
    progress.appendChild(fill);

    var head = make('div', 'pp-head');
    var icon = make('img', 'pp-icon');
    icon.src = 'assets/icons/apple-touch-icon.png';
    icon.alt = '';
    icon.width = 40;
    icon.height = 40;

    var headCopy = make('div', 'pp-head-copy');
    var kicker = make('p', 'pp-kicker', 'Member savings');
    var title = make('h2', 'pp-title', 'Unlock up to ' + partnerPct + '% off');
    title.id = 'ppTitle';
    headCopy.append(kicker, title);

    var timerText = make('span', 'pp-timer-text', seconds + 's');
    timerText.setAttribute('aria-hidden', 'true');

    var closeBtn = make('button', 'pp-close', '\u00d7');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close offer');
    closeBtn.addEventListener('click', function () { closePopup(true); });

    head.append(icon, headCopy, timerText, closeBtn);

    var body = make('div', 'pp-body');

    // Offer 1: Home Screen (5% Direct Only, one-time first order inside Home Screen app)
    if (cfg.homeScreenEnabled && !isRunningInHomeScreenApp() && !isHomeScreenRewardUsed()) {
      var directRow = make('div', 'pp-offer');
      var directCopy = make('div', 'pp-offer-copy');
      directCopy.append(
        make('strong', '', directPct + '% off first app order'),
        make('span', '', 'One-time reward when launched from your Home Screen icon. Partner stores excluded.')
      );
      var installBtn = make('button', 'btn btn-secondary pp-install-action', 'Add icon');
      installBtn.type = 'button';
      installBtn.addEventListener('click', function () {
        pausePopupTimer(true);
        closePopup(true);
        triggerInstall();
      });
      directRow.append(directCopy, installBtn);
      body.appendChild(directRow);
    }

    // Offer 2: Partner Store Newsletter (15% Off Partner Stores)
    if (cfg.partnerEnabled) {
      var nlWrap = make('div', 'pp-nl');
      if (isNewsletterJoined()) {
        nlWrap.appendChild(buildUnlockedBox(partnerPct));
      } else {
        nlWrap.append(
          make('strong', 'pp-nl-title', partnerPct + '% off eBay, Amazon & Walmart stores'),
          make('p', 'pp-nl-sub', 'Join our email list to receive your partner store promo code.')
        );
        var form = make('form', 'pp-form');
        form.noValidate = true;

        var lbl = make('label', 'sr-only', 'Email address');
        lbl.htmlFor = 'ppEmail';
        var input = make('input', 'pp-input');
        input.id = 'ppEmail';
        input.type = 'email';
        input.required = true;
        input.autocomplete = 'email';
        input.placeholder = 'you@example.com';

        var hp = make('input', 'hp');
        hp.type = 'text';
        hp.tabIndex = -1;
        hp.autocomplete = 'off';
        hp.setAttribute('aria-hidden', 'true');

        var go = make('button', 'btn btn-primary pp-submit', 'Get ' + partnerPct + '%');
        go.type = 'submit';

        var status = make('p', 'pp-status');
        status.setAttribute('role', 'status');

        form.append(lbl, input, hp, go);
        nlWrap.append(form, status);

        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          pausePopupTimer(true);
          go.disabled = true;
          go.textContent = 'Saving...';
          status.textContent = '';
          status.classList.remove('err');
          var res = await submitNewsletter(input.value, '', hp.value, '7s popup');
          if (res.ok) {
            nlWrap.replaceChildren(buildUnlockedBox(partnerPct));
          } else {
            status.textContent = res.error;
            status.classList.add('err');
            go.disabled = false;
            go.textContent = 'Get ' + partnerPct + '%';
          }
        });
      }
      body.appendChild(nlWrap);
    }

    wrap.append(progress, head, body);

    wrap.addEventListener('pointerenter', function () { pausePopupTimer(false); }, { passive: true });
    wrap.addEventListener('pointerleave', resumePopupTimer, { passive: true });
    wrap.addEventListener('focusin', function () { pausePopupTimer(false); }, { passive: true });
    wrap.addEventListener('focusout', function (e) {
      if (!wrap.contains(e.relatedTarget)) resumePopupTimer();
    });
    wrap.addEventListener('input', function () { pausePopupTimer(true); }, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && popupOpen) closePopup(true);
    });

    document.body.appendChild(wrap);
    popupEl = wrap;
    return wrap;
  }

  function maybeOpenPopup() {
    if (!cfg.popupEnabled) return;
    if (!cfg.homeScreenEnabled && !cfg.partnerEnabled) return;
    if (document.body.classList.contains('is-admin')) return;
    if (safeGet(sessionStorage, SESSION_POPUP_SEEN) === '1') return;
    if (isNewsletterJoined() && (isRunningInHomeScreenApp() || isHomeScreenRewardUsed())) return;

    setTimeout(function () {
      if (document.body.classList.contains('is-admin')) return;
      if (document.querySelector('dialog[open]')) return;
      if (safeGet(sessionStorage, SESSION_POPUP_SEEN) === '1') return;

      var el = buildPopup();
      el.hidden = false;
      popupOpen = true;
      popupPaused = false;
      popupElapsed = 0;
      popupLastTick = 0;
      requestAnimationFrame(function () {
        el.classList.add('is-open');
        popupRaf = requestAnimationFrame(tickPopupTimer);
      });
    }, 1800);
  }

  function bindInstallButtonsNow() {
    var headerBtn = $('installAppBtn');
    if (headerBtn && !headerBtn.dataset.bound) {
      headerBtn.dataset.bound = '1';
      headerBtn.addEventListener('click', triggerInstall);
    }
    var footerBtn = $('footerInstallBtn');
    if (footerBtn && !footerBtn.dataset.bound) {
      footerBtn.dataset.bound = '1';
      footerBtn.addEventListener('click', triggerInstall);
    }
    var stickyBtn = $('stickyInstallBtn');
    if (stickyBtn && !stickyBtn.dataset.bound) {
      stickyBtn.dataset.bound = '1';
      stickyBtn.addEventListener('click', triggerInstall);
    }
    syncInstallButtons();
    syncNewsletterSection();
  }

  function syncStickyInstallVisibility() {
    var stickyBtn = $('stickyInstallBtn');
    if (!stickyBtn) return;
    stickyBtn.hidden = isRunningInHomeScreenApp() || isHomeScreenRewardUsed() || !cfg.homeScreenEnabled;
    if (!stickyBtn.hidden) {
      stickyBtn.textContent = 'Save ' + (Number(cfg.homeScreenPercent) || 5) + '%';
    }
  }

  function init(storeSettings, getClient) {
    getClientFn = getClient;
    var p = (storeSettings && storeSettings.promos && typeof storeSettings.promos === 'object')
      ? storeSettings.promos
      : {};
    cfg = {
      homeScreenEnabled: p.homeScreenEnabled !== false,
      homeScreenPercent: Number(p.homeScreenPercent) > 0 ? Number(p.homeScreenPercent) : 5,
      homeScreenCode: String(p.homeScreenCode || 'HOME5').trim() || 'HOME5',
      partnerEnabled: p.partnerEnabled !== false,
      partnerPercent: Number(p.partnerPercent) > 0 ? Number(p.partnerPercent) : 15,
      partnerCode: String(p.partnerCode || '').trim(),
      popupEnabled: p.popupEnabled !== false,
      popupSeconds: Number(p.popupSeconds) >= 3 ? Number(p.popupSeconds) : 7
    };

    bindInstallButtonsNow();
    syncStickyInstallVisibility();
    maybeOpenPopup();
  }

  registerServiceWorker();
  bindInstallEvents();

  // Bind immediately on DOM ready so buttons & tutorial work even before Supabase responds
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      bindInstallButtonsNow();
      syncStickyInstallVisibility();
    });
  } else {
    bindInstallButtonsNow();
    syncStickyInstallVisibility();
  }

  window.AsaegPromos = {
    init: init,
    isHomeScreenActive: isHomeScreenActive,
    isHomeScreenRewardUsed: isHomeScreenRewardUsed,
    markHomeScreenRewardUsed: markHomeScreenRewardUsed,
    isStandaloneMode: isRunningInHomeScreenApp,
    isNewsletterJoined: isNewsletterJoined,
    getDirectDiscountPercent: getDirectDiscountPercent,
    getPartnerDiscountPercent: getPartnerDiscountPercent,
    getHomeScreenCode: getHomeScreenCode,
    discountedPrice: discountedPrice,
    triggerInstall: triggerInstall,
    closePopup: function () { closePopup(true); }
  };
})();
