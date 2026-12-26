/* =====================================================================
   promos.js — Home Screen App Install (5% Direct Off), Partner Newsletter
   (15% Off Partner Stores), Service Worker & 7-Second Smart Popup
   Zero schema migrations: newsletter signups write to support_messages
   with forward_email=true and [NEWSLETTER_SIGNUP] prefix for admin pings.
   ===================================================================== */
(function () {
  'use strict';

  var STORAGE_INSTALLED = 'asaeg_homescreen_installed';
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

  function $(id) { return document.getElementById(id); }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function safeGet(storage, key) {
    try { return storage.getItem(key); } catch (_) { return null; }
  }
  function safeSet(storage, key, val) {
    try { storage.setItem(key, val); } catch (_) {}
  }

  function isStandaloneMode() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }

  function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  }

  function detectHomeScreenParam() {
    try {
      var params = new URLSearchParams(location.search);
      if (params.get('homescreen') === '1' || isStandaloneMode()) {
        safeSet(localStorage, STORAGE_INSTALLED, '1');
      }
    } catch (_) {}
  }

  function isHomeScreenActive() {
    if (!cfg.homeScreenEnabled) return false;
    return isStandaloneMode() || safeGet(localStorage, STORAGE_INSTALLED) === '1';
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
    syncNewsletterSection();
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    });
  }

  function bindInstallEvents() {
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      syncInstallButtons();
    });

    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      safeSet(localStorage, STORAGE_INSTALLED, '1');
      if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', 'pwa installed');
      emitChange();
      updatePopupInstalledState();
    });

    if (window.matchMedia) {
      var mq = window.matchMedia('(display-mode: standalone)');
      var onChange = function (ev) {
        if (ev.matches) {
          safeSet(localStorage, STORAGE_INSTALLED, '1');
          emitChange();
        }
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
    }
  }

  function syncInstallButtons() {
    var standalone = isStandaloneMode();
    var installed = isHomeScreenActive();
    var pct = Number(cfg.homeScreenPercent) || 5;

    var headerBtn = $('installAppBtn');
    if (headerBtn) {
      if (standalone || !cfg.homeScreenEnabled) {
        headerBtn.hidden = true;
      } else {
        headerBtn.hidden = false;
        headerBtn.textContent = installed ? (pct + '% App Off') : ('Save ' + pct + '%');
        headerBtn.setAttribute('aria-label', installed
          ? (pct + '% home screen discount active on direct checkout')
          : ('Add Asaeg-o to your home screen for ' + pct + '% off direct checkout'));
      }
    }

    var footerBtn = $('footerInstallBtn');
    if (footerBtn) {
      if (standalone || !cfg.homeScreenEnabled) {
        footerBtn.hidden = true;
      } else {
        footerBtn.hidden = false;
        footerBtn.textContent = installed
          ? (pct + '% home screen reward unlocked (direct store)')
          : ('Add to Home Screen — ' + pct + '% off');
      }
    }
  }

  function ensureInstallGuide() {
    if (installGuideDlg) return installGuideDlg;
    var dlg = make('dialog', 'install-guide-dlg');
    dlg.id = 'installGuideDlg';
    dlg.setAttribute('aria-labelledby', 'installGuideTitle');

    var closeBtn = make('button', 'dlg-close', '\u00d7');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close install instructions');
    closeBtn.addEventListener('click', function () { dlg.close(); });

    var box = make('div', 'install-guide-box');
    var icon = make('img', 'install-guide-icon');
    icon.src = '/apple-touch-icon.png';
    icon.alt = 'Asaeg-o Store icon';
    icon.width = 64;
    icon.height = 64;

    var pct = Number(cfg.homeScreenPercent) || 5;
    var title = make('h2', '', 'Add Asaeg-o to your Home Screen');
    title.id = 'installGuideTitle';

    var lead = make('p', 'install-guide-lead',
      'Bookmark Asaeg-o like an app and unlock ' + pct + '% off every direct order on our store. Partner stores (eBay, Amazon, Walmart) are excluded.');

    var steps = make('ol', 'install-guide-steps');
    if (isIOS()) {
      steps.append(
        make('li', '', 'Tap the Share button at the bottom of Safari.'),
        make('li', '', 'Scroll down and tap "Add to Home Screen".'),
        make('li', '', 'Tap "Add" — open from the new icon to shop with ' + pct + '% off direct checkout.')
      );
    } else {
      steps.append(
        make('li', '', 'Open your browser menu (⋮ or Share).'),
        make('li', '', 'Choose "Install app" or "Add to Home Screen".'),
        make('li', '', 'Launch Asaeg-o from your home screen to apply ' + pct + '% off direct orders.')
      );
    }

    var doneBtn = make('button', 'btn btn-primary btn-full', 'I added it — unlock ' + pct + '% off');
    doneBtn.type = 'button';
    doneBtn.addEventListener('click', function () {
      safeSet(localStorage, STORAGE_INSTALLED, '1');
      if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', 'homescreen guide confirmed');
      emitChange();
      updatePopupInstalledState();
      dlg.close();
    });

    var note = make('p', 'install-guide-note', 'Valid on Asaeg-o direct checkout only.');
    box.append(icon, title, lead, steps, doneBtn, note);
    dlg.append(closeBtn, box);
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    document.body.appendChild(dlg);
    installGuideDlg = dlg;
    return dlg;
  }

  async function triggerInstall() {
    if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', 'pwa install clicked');
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        var res = await deferredPrompt.userChoice;
        deferredPrompt = null;
        if (res && res.outcome === 'accepted') {
          safeSet(localStorage, STORAGE_INSTALLED, '1');
          emitChange();
          updatePopupInstalledState();
        }
        return;
      } catch (_) {}
    }
    ensureInstallGuide().showModal();
  }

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

  function pausePopupTimer() {
    if (popupPaused) return;
    popupPaused = true;
    var label = popupEl && popupEl.querySelector('.pp-timer-text');
    if (label) label.textContent = 'Paused';
    var bar = popupEl && popupEl.querySelector('.pp-progress-fill');
    if (bar) bar.classList.add('is-paused');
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

  function updatePopupInstalledState() {
    if (!popupEl) return;
    var act = popupEl.querySelector('.pp-install-action');
    if (!act) return;
    var pct = Number(cfg.homeScreenPercent) || 5;
    if (isHomeScreenActive()) {
      act.textContent = pct + '% off active (direct store)';
      act.disabled = true;
    }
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
    icon.src = '/apple-touch-icon.png';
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

    // Offer 1: Home Screen (5% Direct Only)
    if (cfg.homeScreenEnabled && !isStandaloneMode()) {
      var directRow = make('div', 'pp-offer');
      var directCopy = make('div', 'pp-offer-copy');
      directCopy.append(
        make('strong', '', directPct + '% off Asaeg-o direct'),
        make('span', '', 'Add to Home Screen. Direct store only — not partner stores.')
      );
      var installBtn = make('button', 'btn btn-secondary pp-install-action',
        isHomeScreenActive() ? (directPct + '% off active') : 'Add icon');
      installBtn.type = 'button';
      installBtn.disabled = isHomeScreenActive();
      installBtn.addEventListener('click', function () {
        pausePopupTimer();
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
          pausePopupTimer();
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

    // Pause 7-second auto-close immediately on any genuine user interaction
    ['pointerenter', 'focusin', 'touchstart', 'pointerdown', 'keydown'].forEach(function (evt) {
      wrap.addEventListener(evt, pausePopupTimer, { passive: true });
    });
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
    if (isNewsletterJoined() && (isHomeScreenActive() || isStandaloneMode())) return;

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

    syncInstallButtons();
    syncNewsletterSection();
    maybeOpenPopup();
  }

  detectHomeScreenParam();
  registerServiceWorker();
  bindInstallEvents();

  window.AsaegPromos = {
    init: init,
    isHomeScreenActive: isHomeScreenActive,
    isStandaloneMode: isStandaloneMode,
    isNewsletterJoined: isNewsletterJoined,
    getDirectDiscountPercent: getDirectDiscountPercent,
    getPartnerDiscountPercent: getPartnerDiscountPercent,
    getHomeScreenCode: getHomeScreenCode,
    discountedPrice: discountedPrice,
    triggerInstall: triggerInstall,
    closePopup: function () { closePopup(true); }
  };
})();
