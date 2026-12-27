/* =====================================================================
   dashboard.js — Executive Admin Console Logic
   Full Supabase compatibility with zero schema migrations:
   - Existing `products` columns preserved identically
   - Partner storefront URLs stored in `store_settings.settings.storeLinks`
   - Per-SKU eBay/Amazon/Walmart offers stored in `store_settings.settings.marketplaceOffers`
   - Inline confirmation buttons replace native confirm() dialogs
   - Inline SVG Daily Visits bar chart from live `site_events`
   ===================================================================== */
(function () {
  'use strict';

  var CONFIG = window.ASAEG_CONFIG || {};
  var sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
  var BUCKET = CONFIG.productImageBucket || 'product-images';

  var SETTING_FIELDS = ['name', 'siteUrl', 'currency', 'contactEmail', 'paypalBusiness',
    'description', 'heroEyebrow', 'heroTitle', 'heroLead', 'storyBody1', 'shippingPolicy', 'returnPolicy'];

  var INBOX_LIMIT = 100;
  var INBOX_REFRESH_MS = 60000;

  var currentSettings = {};
  var allProducts = [];
  var entering = false;

  function $(id) { return document.getElementById(id); }

  function setMsg(id, text, tone) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg' + (tone === 'err' ? ' err' : tone === 'ok' ? ' ok' : '');
  }

  function toBool(v, fallback) {
    if (v === true || v === 'true') return true;
    if (v === false || v === 'false') return false;
    return fallback;
  }

  function cell(text, className) {
    var td = document.createElement('td');
    td.textContent = text == null ? '' : String(text);
    if (className) td.className = className;
    return td;
  }

  function armDeleteButton(btn, label, onConfirm) {
    var armed = false;
    var timer = null;
    btn.addEventListener('click', function () {
      if (!armed) {
        armed = true;
        btn.textContent = 'Confirm?';
        btn.classList.add('armed');
        timer = setTimeout(function () {
          armed = false;
          btn.textContent = label;
          btn.classList.remove('armed');
        }, 4000);
        return;
      }
      clearTimeout(timer);
      onConfirm();
    });
  }

  /* ---------- Views & Sidebar Highlight ---------- */
  function show(view) {
    $('loginView').classList.toggle('hidden', view !== 'login');
    $('adminView').classList.toggle('hidden', view !== 'admin');
  }

  function scrollToHash() {
    var id = decodeURIComponent(location.hash.slice(1));
    var target = id && document.getElementById(id);
    if (target) target.scrollIntoView({ block: 'start' });
  }

  function setupNavHighlight() {
    var links = Array.from(document.querySelectorAll('#dashNav a'));
    var titleEl = $('topSectionTitle');
    links.forEach(function (link) {
      link.addEventListener('click', function () {
        links.forEach(function (l) { l.classList.remove('is-active'); });
        link.classList.add('is-active');
        if (titleEl) titleEl.textContent = link.textContent.trim();
      });
    });
  }

  function isAdminView() {
    return !$('adminView').classList.contains('hidden');
  }

  var currentUserId = null;
  var currentAdminProfile = { role: 'admin', displayName: '' };

  async function isAdmin(user) {
    var res = await sb.from('admins').select('*').eq('user_id', user.id).maybeSingle();
    if (!res.error && res.data) {
      currentUserId = user.id;
      currentAdminProfile = {
        role: String(res.data.role || 'admin').toLowerCase(),
        displayName: String(res.data.display_name || '').trim()
      };
      var roleTag = document.querySelector('.sb-brand span');
      if (roleTag) roleTag.textContent = currentAdminProfile.role === 'ceo' ? 'CEO' : 'Admin';
      if ($('liveAgentName')) {
        var saved = '';
        try { saved = localStorage.getItem('asaeg_agent_name') || ''; } catch (_) {}
        var fallback = currentAdminProfile.displayName || (currentAdminProfile.role === 'ceo' ? 'CEO' : 'Asaeg-o Team');
        $('liveAgentName').value = saved || fallback;
      }
      return true;
    }
    return false;
  }

  async function enterIfAdmin() {
    if (entering) return;
    entering = true;
    try {
      var session = (await sb.auth.getSession()).data.session;
      if (session && await isAdmin(session.user)) {
        show('admin');
        await Promise.all([loadSettings(), loadMessages(), loadLiveChats(), loadRows(), loadVisitors()]);
        if (window.AsaegStudioBuilder && !window.__studioReady) {
          window.__studioReady = true;
          window.AsaegStudioBuilder.init({
            getClient: function () { return sb; },
            getBucket: function () { return BUCKET; },
            getProducts: function () { return allProducts; },
            getMediaMap: function () { return currentSettings.productMedia || {}; },
            saveMediaMap: async function (nextMap) {
              var nextSettings = Object.assign({}, currentSettings, { productMedia: nextMap });
              var r = await persistSettings(nextSettings);
              if (!r.error) renderItemsTable();
              return r;
            }
          });
        } else if (window.AsaegStudioBuilder) {
          window.AsaegStudioBuilder.refresh();
        }
        scrollToHash();
      } else {
        if (session) await sb.auth.signOut();
        show('login');
      }
    } finally {
      entering = false;
    }
  }

  /* ---------- Auth ---------- */
  $('loginForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('loginBtn').disabled = true;
    setMsg('loginMsg', 'Signing in...', '');
    var res = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
    $('password').value = '';
    $('loginBtn').disabled = false;
    if (res.error || !res.data.user || !(await isAdmin(res.data.user))) {
      await sb.auth.signOut();
      setMsg('loginMsg', 'Sign-in failed, or this account does not have admin access.', 'err');
      return;
    }
    setMsg('loginMsg', '', '');
    enterIfAdmin();
  });

  $('logout').addEventListener('click', async function () {
    await sb.auth.signOut();
    show('login');
  });

  $('copyStoreUrl').addEventListener('click', function () {
    var url = location.origin + '/';
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(function () {
        $('copyStoreUrl').textContent = 'Copied link';
        setTimeout(function () { $('copyStoreUrl').textContent = 'Copy store link'; }, 2000);
      }).catch(function () {});
    }
  });

  $('refreshAllBtn').addEventListener('click', async function () {
    $('refreshAllBtn').disabled = true;
    $('refreshAllBtn').textContent = 'Refreshing...';
    await Promise.all([loadSettings(), loadMessages(), loadLiveChats(), loadRows(), loadVisitors()]);
    $('refreshAllBtn').disabled = false;
    $('refreshAllBtn').textContent = 'Refresh data';
  });

  /* ---------- Store Settings & Partner Storefronts ---------- */
  async function loadSettings() {
    var res = await sb.from('store_settings').select('settings').eq('id', 1).maybeSingle();
    if (res.error) { setMsg('settingsMsg', 'Could not load settings: ' + res.error.message, 'err'); return; }
    var s = (res.data && res.data.settings) || {};
    currentSettings = s;

    SETTING_FIELDS.forEach(function (k) { $('s_' + k).value = s[k] || ''; });
    $('s_featured').value = Array.isArray(s.featured) ? s.featured.join(', ') : '';

    var links = s.storeLinks || {};
    $('sl_ebay').value = links.ebay || '';
    $('sl_amazon').value = links.amazon || '';
    $('sl_walmart').value = links.walmart || '';
    $('sl_disclosure').value = links.disclosure || '';

    fillSupport(s.support || {});
    fillPromos(s.promos || {});
    fillCommerce(s.commerce || {});
    renderItemsTable();
  }

  function fillCommerce(c) {
    if (!$('cm_taxEnabled')) return;
    $('cm_taxEnabled').value = String(toBool(c.taxEnabled, true));
    $('cm_taxRate').value = Number.isFinite(Number(c.taxRate)) ? Number(c.taxRate) : 8.875;
    $('cm_taxLabel').value = c.taxLabel || 'Sales tax';
    $('cm_taxOnShipping').value = String(toBool(c.taxOnShipping, false));
    $('cm_freeThreshold').value = Number(c.freeShippingThreshold) > 0 ? Number(c.freeShippingThreshold) : '';

    var rates = Array.isArray(c.shippingRates) ? c.shippingRates : [];
    var std = rates.find(function (r) { return r && r.id === 'standard'; }) || { label: 'Standard', price: 7.95, eta: '3–5 business days' };
    var exp = rates.find(function (r) { return r && r.id === 'express'; }) || { label: 'Express', price: 16.95, eta: '1–2 business days' };
    var pkp = rates.find(function (r) { return r && r.id === 'pickup'; });

    $('cm_stdLabel').value = std.label || 'Standard';
    $('cm_stdPrice').value = std.price != null ? std.price : 7.95;
    $('cm_stdEta').value = std.eta || '';
    $('cm_expLabel').value = exp.label || 'Express';
    $('cm_expPrice').value = exp.price != null ? exp.price : 16.95;
    $('cm_expEta').value = exp.eta || '';
    $('cm_pickupEnabled').value = String(pkp !== undefined ? Boolean(pkp) : true);
    $('cm_pickupEta').value = (pkp && pkp.eta) || 'Free · Email pickup';
  }

  function readCommerce() {
    if (!$('cm_taxEnabled')) return currentSettings.commerce || {};
    var rates = [
      {
        id: 'standard',
        label: $('cm_stdLabel').value.trim() || 'Standard',
        price: Math.max(0, Number($('cm_stdPrice').value) || 0),
        eta: $('cm_stdEta').value.trim() || '3–5 business days'
      },
      {
        id: 'express',
        label: $('cm_expLabel').value.trim() || 'Express',
        price: Math.max(0, Number($('cm_expPrice').value) || 0),
        eta: $('cm_expEta').value.trim() || '1–2 business days'
      }
    ];
    if ($('cm_pickupEnabled').value === 'true') {
      rates.push({
        id: 'pickup',
        label: 'Local Pickup',
        price: 0,
        eta: $('cm_pickupEta').value.trim() || 'Free · Email pickup'
      });
    }
    return {
      taxEnabled: $('cm_taxEnabled').value === 'true',
      taxRate: Math.min(25, Math.max(0, Number($('cm_taxRate').value) || 0)),
      taxLabel: $('cm_taxLabel').value.trim() || 'Sales tax',
      taxOnShipping: $('cm_taxOnShipping').value === 'true',
      freeShippingThreshold: Math.max(0, Number($('cm_freeThreshold').value) || 0),
      shippingRates: rates
    };
  }

  function fillPromos(p) {
    if (!$('pr_homeEnabled')) return;
    $('pr_homeEnabled').value = String(toBool(p.homeScreenEnabled, true));
    $('pr_homePct').value = Number(p.homeScreenPercent) > 0 ? Number(p.homeScreenPercent) : 5;
    $('pr_homeCode').value = p.homeScreenCode || 'HOME5';
    $('pr_partnerEnabled').value = String(toBool(p.partnerEnabled, true));
    $('pr_partnerPct').value = Number(p.partnerPercent) > 0 ? Number(p.partnerPercent) : 15;
    $('pr_partnerCode').value = p.partnerCode || '';
    $('pr_popupEnabled').value = String(toBool(p.popupEnabled, true));
    $('pr_popupSeconds').value = Number(p.popupSeconds) >= 3 ? Number(p.popupSeconds) : 7;
  }

  function readPromos() {
    if (!$('pr_homeEnabled')) return currentSettings.promos || {};
    return {
      homeScreenEnabled: $('pr_homeEnabled').value === 'true',
      homeScreenPercent: Math.min(50, Math.max(1, Number($('pr_homePct').value) || 5)),
      homeScreenCode: $('pr_homeCode').value.trim() || 'HOME5',
      partnerEnabled: $('pr_partnerEnabled').value === 'true',
      partnerPercent: Math.min(50, Math.max(1, Number($('pr_partnerPct').value) || 15)),
      partnerCode: $('pr_partnerCode').value.trim(),
      popupEnabled: $('pr_popupEnabled').value === 'true',
      popupSeconds: Math.min(30, Math.max(3, Number($('pr_popupSeconds').value) || 7))
    };
  }

  function readSettings() {
    var settings = Object.assign({}, currentSettings);
    SETTING_FIELDS.forEach(function (k) { settings[k] = $('s_' + k).value.trim(); });
    settings.featured = $('s_featured').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    settings.storeLinks = {
      ebay: $('sl_ebay').value.trim(),
      amazon: $('sl_amazon').value.trim(),
      walmart: $('sl_walmart').value.trim(),
      disclosure: $('sl_disclosure').value.trim()
    };
    settings.support = readSupport();
    settings.promos = readPromos();
    settings.commerce = readCommerce();
    return settings;
  }

  async function persistSettings(nextSettings) {
    var res = await sb.from('store_settings').upsert({
      id: 1,
      settings: nextSettings,
      updated_at: new Date().toISOString()
    });
    if (!res.error) currentSettings = nextSettings;
    return res;
  }

  $('settingsForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('settingsSave').disabled = true;
    var res = await persistSettings(readSettings());
    $('settingsSave').disabled = false;
    setMsg('settingsMsg', res.error ? 'Save failed: ' + res.error.message : 'All settings saved successfully.', res.error ? 'err' : 'ok');
  });

  function fillSupport(sp) {
    $('sp_enabled').value = String(toBool(sp.enabled, true));
    $('sp_side').value = sp.side === 'left' ? 'left' : 'right';
    $('sp_label').value = sp.label || '';
    $('sp_greeting').value = sp.greeting || '';
    $('sp_hours').value = sp.hours || '';
    $('sp_email').value = sp.email || '';
    $('sp_phone').value = sp.phone || '';
    $('sp_whatsapp').value = sp.whatsapp || '';
    $('sp_showForm').value = String(toBool(sp.showForm, true));
  }

  function readSupport() {
    return {
      enabled: $('sp_enabled').value === 'true',
      side: $('sp_side').value === 'left' ? 'left' : 'right',
      label: $('sp_label').value.trim(),
      greeting: $('sp_greeting').value.trim(),
      hours: $('sp_hours').value.trim(),
      email: $('sp_email').value.trim(),
      phone: $('sp_phone').value.trim(),
      whatsapp: $('sp_whatsapp').value.replace(/[^0-9]/g, ''),
      showForm: $('sp_showForm').value === 'true'
    };
  }

  /* ---------- Customer Inbox, Orders & Promo Code Pings ---------- */
  var SIGNUP_MARKER = '[NEWSLETTER_SIGNUP]';
  var ORDER_MARKER = '[ORDER] ';
  var AGENT_MARKER = '[LIVE_AGENT]';
  var promoRowsList = [];
  var orderRowsList = [];
  var trackingMap = {};
  var threads = {};
  var activeKey = null;

  function formatUSPhone(raw) {
    var digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 10) return '+1 (' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6);
    if (digits.length === 11 && digits[0] === '1') {
      return '+1 (' + digits.slice(1, 4) + ') ' + digits.slice(4, 7) + '-' + digits.slice(7);
    }
    return String(raw || '');
  }

  function buildCarrierUrl(carrier, num) {
    var clean = String(num || '').replace(/\s+/g, '');
    if (!clean) return '';
    var c = String(carrier || '').toLowerCase();
    if (c === 'usps') return 'https://tools.usps.com/go/TrackConfirmAction?tLabels=' + encodeURIComponent(clean);
    if (c === 'ups') return 'https://www.ups.com/track?tracknum=' + encodeURIComponent(clean);
    if (c === 'fedex') return 'https://www.fedex.com/fedextrack/?trknbr=' + encodeURIComponent(clean);
    if (c === 'dhl') return 'https://www.dhl.com/us-en/home/tracking.html?tracking-id=' + encodeURIComponent(clean);
    return '';
  }

  function isNewsletterRow(row) {
    return String(row && row.message || '').indexOf(SIGNUP_MARKER) === 0;
  }
  function isOrderRow(row) {
    return String(row && row.message || '').indexOf(ORDER_MARKER) === 0;
  }
  function parseOrder(row) {
    try {
      var raw = String(row.message || '').slice(ORDER_MARKER.length);
      return JSON.parse(raw);
    } catch (_) {
      return { orderId: 'ORD-' + String(row.id || '').slice(0, 6).toUpperCase(), title: 'Order', sku: '', qty: 1, total: 0 };
    }
  }

  function threadKey(row) {
    return String(row.email || '').trim().toLowerCase() || String(row.id);
  }

  function groupThreads(rows) {
    var map = {};
    rows.forEach(function (row) {
      var key = threadKey(row);
      if (!map[key]) map[key] = { key: key, name: row.name || 'Customer', email: row.email || '', messages: [] };
      map[key].messages.push(row);
    });
    return map;
  }

  function isLive(row, now) {
    return row.forward_email === true || new Date(row.expires_at) > now;
  }

  function timeLeft(row, now) {
    if (row.forward_email) return 'Email copy requested';
    var ms = new Date(row.expires_at) - now;
    if (ms <= 0) return 'Expired';
    var hours = Math.floor(ms / 3600000);
    var minutes = Math.floor((ms % 3600000) / 60000);
    return 'Expires in ' + hours + 'h ' + minutes + 'm';
  }

  async function loadMessages() {
    var res = await sb.from('support_messages')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(INBOX_LIMIT);
    if (res.error) { setMsg('msgsMsg', 'Could not load messages: ' + res.error.message, 'err'); return; }

    var now = new Date();
    var allRows = res.data || [];
    orderRowsList = allRows.filter(isOrderRow);
    promoRowsList = allRows.filter(isNewsletterRow);
    var supportRows = allRows.filter(function (row) {
      return !isOrderRow(row) && !isNewsletterRow(row) && isLive(row, now);
    });

    threads = groupThreads(supportRows);
    var keys = Object.keys(threads);
    if (!keys.length) activeKey = null;
    else if (!activeKey || !threads[activeKey]) activeKey = keys[0];

    try {
      var tRes = await sb.from('order_tracking').select('*').limit(500);
      var nextMap = {};
      if (!tRes.error && Array.isArray(tRes.data)) {
        tRes.data.forEach(function (t) {
          if (t && t.order_id) nextMap[String(t.order_id).toUpperCase()] = t;
        });
      }
      trackingMap = nextMap;
    } catch (_) {
      trackingMap = {};
    }

    setMsg('msgsMsg', '', '');
    renderOrders();
    renderThreads(now);
    renderThread(now);
    renderPromoQueue();
  }

  function trackingFor(ord) {
    var id = String((ord && ord.orderId) || '').toUpperCase();
    return (id && trackingMap[id]) || null;
  }

  function orderStatusFor(row, ord) {
    var t = trackingFor(ord);
    if (t && t.status) return t.status;
    var map = currentSettings.orderStatuses || {};
    return map[ord.orderId] || (row.handled ? 'shipped' : (ord.status || 'pending'));
  }

  function renderOrders() {
    var statsHost = $('orderStats');
    var tbody = $('orderRows');
    if (!tbody || !statsHost) return;

    var filter = ($('orderStatusFilter') && $('orderStatusFilter').value) || 'all';
    var parsed = orderRowsList.map(function (row) {
      var ord = parseOrder(row);
      var status = orderStatusFor(row, ord);
      return { row: row, ord: ord, status: status };
    });

    var pendingCount = parsed.filter(function (x) { return x.status === 'pending' || x.status === 'processing'; }).length;
    var toFulfillCount = parsed.filter(function (x) { return x.status === 'processing'; }).length;
    var shippedCount = parsed.filter(function (x) { return x.status === 'shipped' || x.status === 'delivered'; }).length;
    var totalRev = parsed
      .filter(function (x) { return x.status !== 'cancelled'; })
      .reduce(function (sum, x) { return sum + (Number(x.ord.total) || 0); }, 0);

    var navBadge = $('ordersNavBadge');
    if (navBadge) {
      navBadge.hidden = pendingCount === 0;
      navBadge.textContent = String(pendingCount);
    }
    var topPing = $('ordersPingTop');
    if (topPing) {
      topPing.hidden = pendingCount === 0;
      topPing.textContent = pendingCount + (pendingCount === 1 ? ' pending order' : ' pending orders');
    }

    statsHost.replaceChildren();
    [
      ['Pending payment', parsed.filter(function (x) { return x.status === 'pending'; }).length, ''],
      ['To fulfill', toFulfillCount, toFulfillCount > 0 ? 'bad' : ''],
      ['Shipped / done', shippedCount, shippedCount > 0 ? 'good' : ''],
      ['Order total', '$' + totalRev.toFixed(2), totalRev > 0 ? 'good' : '']
    ].forEach(function (pair) {
      var box = document.createElement('div');
      box.className = 'stat';
      var lbl = document.createElement('div');
      lbl.className = 'stat-label';
      lbl.textContent = pair[0];
      var num = document.createElement('div');
      num.className = 'stat-num' + (pair[2] ? ' ' + pair[2] : '');
      num.textContent = String(pair[1]);
      box.append(lbl, num);
      statsHost.appendChild(box);
    });

    tbody.replaceChildren();
    var filtered = parsed.filter(function (x) { return filter === 'all' || x.status === filter; });
    if (!filtered.length) {
      var trE = document.createElement('tr');
      var tdE = document.createElement('td');
      tdE.colSpan = 8;
      tdE.className = 'hint';
      tdE.style.padding = '24px';
      tdE.style.textAlign = 'center';
      tdE.textContent = parsed.length ? 'No orders match this status filter.' : 'No orders placed yet. Storefront checkouts appear here permanently with full tax, shipping, and address details.';
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      return;
    }

    var statusLabels = [
      ['pending', 'Pending payment'],
      ['processing', 'To fulfill'],
      ['shipped', 'Shipped'],
      ['delivered', 'Delivered'],
      ['return_label', 'Return label sent'],
      ['refunded', 'Refunded'],
      ['cancelled', 'Cancelled']
    ];

    filtered.forEach(function (entry) {
      var row = entry.row;
      var ord = entry.ord;
      var tr = document.createElement('tr');

      var idTd = document.createElement('td');
      var idStrong = document.createElement('div');
      idStrong.className = 'mono';
      idStrong.style.fontWeight = '600';
      idStrong.textContent = ord.orderId || 'ORDER';
      var idWhen = document.createElement('div');
      idWhen.className = 'hint';
      idWhen.textContent = formatNY(row.created_at);
      idTd.append(idStrong, idWhen);

      var custTd = document.createElement('td');
      var cName = document.createElement('div');
      cName.style.fontWeight = '600';
      cName.textContent = row.name || 'Customer';
      var cEmail = document.createElement('div');
      cEmail.className = 'hint';
      cEmail.textContent = row.email || '';
      custTd.append(cName, cEmail);
      if (ord.phone) {
        var cPhone = document.createElement('a');
        cPhone.className = 'hint';
        cPhone.style.display = 'inline-block';
        cPhone.style.color = 'var(--accent)';
        cPhone.style.textDecoration = 'none';
        cPhone.style.fontVariantNumeric = 'tabular-nums';
        var pDigits = String(ord.phone).replace(/\D/g, '');
        var telHref = pDigits.length === 10 ? '+1' + pDigits : (pDigits.length === 11 && pDigits[0] === '1' ? '+' + pDigits : String(ord.phone).replace(/[^\d+]/g, ''));
        cPhone.href = 'tel:' + telHref;
        cPhone.textContent = formatUSPhone(ord.phone);
        custTd.appendChild(cPhone);
      }
      var cAddr = document.createElement('div');
      cAddr.className = 'hint';
      cAddr.style.maxWidth = '220px';
      cAddr.textContent = (ord.shippingMethod ? ord.shippingMethod + ' · ' : '') + (ord.address || '—');
      custTd.appendChild(cAddr);

      var itemTd = document.createElement('td');
      var iTitle = document.createElement('div');
      iTitle.textContent = (ord.qty || 1) + '× ' + (ord.title || 'Item');
      var iMeta = document.createElement('div');
      iMeta.className = 'hint mono';
      iMeta.textContent = [
        ord.sku ? 'SKU ' + ord.sku : '',
        ord.shipping != null ? 'Ship $' + Number(ord.shipping).toFixed(2) : '',
        ord.tax != null ? 'Tax $' + Number(ord.tax).toFixed(2) : '',
        Number(ord.discount) > 0 ? '-$' + Number(ord.discount).toFixed(2) : ''
      ].filter(Boolean).join(' · ');
      itemTd.append(iTitle, iMeta);

      var totalTd = cell('$' + (Number(ord.total) || 0).toFixed(2), 'num');
      var payTd = cell(ord.paymentMethod === 'stripe' ? 'Stripe' : (ord.paymentMethod === 'paypal' ? 'PayPal' : 'Direct'));

      var statusTd = document.createElement('td');
      var sel = document.createElement('select');
      sel.style.minHeight = '32px';
      sel.style.padding = '4px 8px';
      sel.style.fontSize = '12px';
      sel.style.minWidth = '130px';
      statusLabels.forEach(function (pair) {
        var opt = document.createElement('option');
        opt.value = pair[0];
        opt.textContent = pair[1];
        if (entry.status === pair[0]) opt.selected = true;
        sel.appendChild(opt);
      });
      var trk = trackingFor(ord);
      sel.addEventListener('change', async function () {
        var nextStatus = sel.value;
        var map = Object.assign({}, currentSettings.orderStatuses || {});
        map[ord.orderId] = nextStatus;
        var handled = nextStatus === 'shipped' || nextStatus === 'delivered' || nextStatus === 'refunded' || nextStatus === 'cancelled';
        var sRes = await persistSettings(Object.assign({}, currentSettings, { orderStatuses: map }));
        await sb.from('support_messages').update({ handled: handled }).eq('id', row.id);
        try {
          await sb.from('order_tracking').upsert({
            order_id: String(ord.orderId || '').toUpperCase(),
            status: nextStatus,
            carrier: (trk && trk.carrier) || null,
            tracking_number: (trk && trk.tracking_number) || null,
            tracking_url: (trk && trk.tracking_url) || null,
            item_title: String(ord.title || '').slice(0, 120) || null,
            sku: String(ord.sku || '').slice(0, 48) || null,
            updated_at: new Date().toISOString()
          }, { onConflict: 'order_id' });
        } catch (_) {}
        if (sRes.error) setMsg('commerceMsg', 'Status update failed: ' + sRes.error.message, 'err');
        else loadMessages();
      });
      statusTd.appendChild(sel);

      var trackTd = document.createElement('td');
      var trackWrap = document.createElement('div');
      trackWrap.style.display = 'grid';
      trackWrap.style.gap = '4px';
      trackWrap.style.minWidth = '155px';

      var carrierSel = document.createElement('select');
      carrierSel.ariaLabel = 'Carrier for ' + (ord.orderId || 'order');
      carrierSel.style.minHeight = '30px';
      carrierSel.style.padding = '3px 6px';
      carrierSel.style.fontSize = '12px';
      ['USPS', 'UPS', 'FedEx', 'DHL', 'Local Pickup', 'Other'].forEach(function (name) {
        var opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        if (trk && trk.carrier === name) opt.selected = true;
        carrierSel.appendChild(opt);
      });

      var trackInput = document.createElement('input');
      trackInput.type = 'text';
      trackInput.placeholder = 'Tracking #';
      trackInput.value = (trk && trk.tracking_number) || '';
      trackInput.maxLength = 64;
      trackInput.style.minHeight = '30px';
      trackInput.style.padding = '4px 7px';
      trackInput.style.fontSize = '12px';
      trackInput.style.fontFamily = 'var(--font-mono)';

      var trackRow = document.createElement('div');
      trackRow.style.display = 'flex';
      trackRow.style.gap = '4px';
      trackRow.style.alignItems = 'center';

      var saveTrack = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost small', textContent: 'Save' });
      saveTrack.style.minHeight = '28px';
      saveTrack.style.padding = '2px 8px';
      saveTrack.style.fontSize = '11px';
      saveTrack.addEventListener('click', async function () {
        var oid = String(ord.orderId || '').toUpperCase();
        if (!oid) return;
        var carrier = carrierSel.value;
        var tNum = trackInput.value.trim();
        var tUrl = buildCarrierUrl(carrier, tNum) || null;
        var nextStatus = sel.value;
        if (tNum && (nextStatus === 'pending' || nextStatus === 'processing')) {
          nextStatus = 'shipped';
        }
        saveTrack.disabled = true;
        saveTrack.textContent = 'Saving...';
        var res = await sb.from('order_tracking').upsert({
          order_id: oid,
          status: nextStatus,
          carrier: carrier || null,
          tracking_number: tNum || null,
          tracking_url: tUrl,
          item_title: String(ord.title || '').slice(0, 120) || null,
          sku: String(ord.sku || '').slice(0, 48) || null,
          updated_at: new Date().toISOString()
        }, { onConflict: 'order_id' });
        if (res.error) {
          saveTrack.disabled = false;
          saveTrack.textContent = 'Save';
          setMsg('commerceMsg', 'Tracking save failed (make sure Supabase Section 8 SQL is run): ' + res.error.message, 'err');
          return;
        }
        var map = Object.assign({}, currentSettings.orderStatuses || {});
        map[ord.orderId] = nextStatus;
        await persistSettings(Object.assign({}, currentSettings, { orderStatuses: map }));
        if (nextStatus === 'shipped' || nextStatus === 'delivered' || nextStatus === 'refunded' || nextStatus === 'cancelled') {
          await sb.from('support_messages').update({ handled: true }).eq('id', row.id);
        }
        setMsg('commerceMsg', 'Tracking saved for ' + oid + '.', 'ok');
        await loadMessages();
      });

      trackRow.appendChild(saveTrack);
      if (trk && trk.tracking_url) {
        var tLink = document.createElement('a');
        tLink.href = trk.tracking_url;
        tLink.target = '_blank';
        tLink.rel = 'noopener noreferrer';
        tLink.className = 'hint';
        tLink.style.color = 'var(--accent)';
        tLink.style.fontSize = '11px';
        tLink.style.textDecoration = 'none';
        tLink.textContent = 'Track ↗';
        trackRow.appendChild(tLink);
      }
      trackWrap.append(carrierSel, trackInput, trackRow);
      trackTd.appendChild(trackWrap);

      var actTd = document.createElement('td');
      var wrap = document.createElement('div');
      wrap.className = 'row-actions';

      var copyAddr = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost small', textContent: 'Copy addr' });
      copyAddr.addEventListener('click', function () {
        var txt = [row.name, ord.address, ord.phone ? 'Phone: ' + formatUSPhone(ord.phone) : '', row.email].filter(Boolean).join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(function () {
            copyAddr.textContent = 'Copied';
            setTimeout(function () { copyAddr.textContent = 'Copy addr'; }, 1600);
          }).catch(function () {});
        }
      });

      var mail = document.createElement('a');
      mail.className = 'btn-link ghost small';
      var activeCarrier = (trk && trk.carrier) || '';
      var activeNum = (trk && trk.tracking_number) || '';
      var activeUrl = (trk && trk.tracking_url) || '';
      var mailBody = 'Hi ' + (row.name || 'there') + ',\n\n'
        + 'Here is an update on your Asaeg-o order ' + (ord.orderId || '') + ' (' + (ord.title || 'Item') + '):\n'
        + 'Status: ' + entry.status.replace('_', ' ') + '\n'
        + (activeNum ? 'Carrier: ' + activeCarrier + '\nTracking #: ' + activeNum + '\n' : '')
        + (activeUrl ? 'Track online: ' + activeUrl + '\n' : '')
        + '\nYou can also check live status anytime in Help → Track order on our website.\n\nThank you for shopping with Asaeg-o!';
      mail.href = 'mailto:' + encodeURIComponent(row.email || '')
        + '?subject=' + encodeURIComponent('Update on your Asaeg-o order ' + (ord.orderId || ''))
        + '&body=' + encodeURIComponent(mailBody);
      mail.textContent = 'Email';

      var del = Object.assign(document.createElement('button'), { type: 'button', className: 'danger small', textContent: 'Delete' });
      armDeleteButton(del, 'Delete', async function () {
        var r = await sb.from('support_messages').delete().eq('id', row.id);
        if (r.error) setMsg('commerceMsg', 'Delete failed: ' + r.error.message, 'err');
        else loadMessages();
      });

      wrap.append(copyAddr, mail, del);
      actTd.appendChild(wrap);

      tr.append(idTd, custTd, itemTd, totalTd, payTd, statusTd, trackTd, actTd);
      tbody.appendChild(tr);
    });
  }

  function extractSignupSource(msg) {
    var m = String(msg || '').match(/Source:\s*([^|]+)/i);
    return m ? m[1].trim() : 'storefront';
  }

  function renderPromoQueue() {
    var pending = promoRowsList.filter(function (r) { return !r.handled; }).length;

    var badge = $('promoNavBadge');
    if (badge) {
      badge.hidden = pending === 0;
      badge.textContent = String(pending);
    }
    var topPing = $('promoPingTop');
    if (topPing) {
      topPing.hidden = pending === 0;
      topPing.textContent = pending + (pending === 1 ? ' promo ping' : ' promo pings');
    }
    var banner = $('promoPingBanner');
    var bannerText = $('promoPingBannerText');
    if (banner && bannerText) {
      banner.hidden = pending === 0;
      bannerText.textContent = pending + (pending === 1
        ? ' new newsletter signup waiting for a 15% partner promo code email.'
        : ' new newsletter signups waiting for a 15% partner promo code email.');
    }

    var tbody = $('promoRows');
    if (!tbody) return;
    tbody.replaceChildren();

    if (!promoRowsList.length) {
      var trE = document.createElement('tr');
      var tdE = document.createElement('td');
      tdE.colSpan = 5;
      tdE.className = 'hint';
      tdE.style.padding = '22px';
      tdE.style.textAlign = 'center';
      tdE.textContent = 'No newsletter signups yet. New signups from the popup or footer appear here as promo code pings.';
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      return;
    }

    var promosCfg = currentSettings.promos || {};
    var partnerPct = Number(promosCfg.partnerPercent) > 0 ? Number(promosCfg.partnerPercent) : 15;
    var secretCode = String(promosCfg.partnerCode || '').trim();

    promoRowsList.forEach(function (row) {
      var tr = document.createElement('tr');
      tr.appendChild(cell(row.email || '—', 'mono'));
      tr.appendChild(cell(extractSignupSource(row.message)));
      tr.appendChild(cell(formatNY(row.created_at)));
      tr.appendChild(cell(row.handled ? 'Code sent' : 'Ping: send ' + partnerPct + '% code', row.handled ? '' : 'tone-bad'));

      var actions = document.createElement('td');
      var wrap = document.createElement('div');
      wrap.className = 'row-actions';

      var copyBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost small', textContent: 'Copy' });
      copyBtn.addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(row.email || '').then(function () {
            copyBtn.textContent = 'Copied';
            setTimeout(function () { copyBtn.textContent = 'Copy'; }, 1600);
          }).catch(function () {});
        }
      });

      var mailBtn = document.createElement('a');
      mailBtn.className = 'btn-link ghost small';
      var subject = 'Your ' + partnerPct + '% off partner store promo code from Asaeg-o';
      var bodyText = secretCode
        ? 'Thanks for joining the Asaeg-o newsletter!\n\nHere is your ' + partnerPct + '% off promo code for our partner stores: ' + secretCode + '\n\nThank you for shopping with us!'
        : 'Thanks for joining the Asaeg-o newsletter!\n\nHere is your ' + partnerPct + '% off promo code for our partner stores: [ENTER CODE]\n\nThank you for shopping with us!';
      mailBtn.href = 'mailto:' + encodeURIComponent(row.email || '') + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(bodyText);
      mailBtn.textContent = 'Email ' + partnerPct + '%';

      var markBtn = Object.assign(document.createElement('button'), {
        type: 'button', className: 'ghost small', textContent: row.handled ? 'Undo' : 'Mark sent'
      });
      markBtn.addEventListener('click', async function () {
        var r = await sb.from('support_messages').update({ handled: !row.handled }).eq('id', row.id);
        if (r.error) setMsg('promoSettingsMsg', 'Update failed: ' + r.error.message, 'err');
        else loadMessages();
      });

      var delBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'danger small', textContent: 'Delete' });
      armDeleteButton(delBtn, 'Delete', async function () {
        var r = await sb.from('support_messages').delete().eq('id', row.id);
        if (r.error) setMsg('promoSettingsMsg', 'Delete failed: ' + r.error.message, 'err');
        else loadMessages();
      });

      wrap.append(copyBtn, mailBtn, markBtn, delBtn);
      actions.appendChild(wrap);
      tr.appendChild(actions);
      tbody.appendChild(tr);
    });
  }

  function renderThreads(now) {
    var list = $('threads');
    list.replaceChildren();
    var keys = Object.keys(threads);
    if (!keys.length) {
      var empty = document.createElement('li');
      empty.className = 'empty-state';
      empty.textContent = 'No active customer messages.';
      list.appendChild(empty);
      return;
    }
    keys.forEach(function (key) {
      var t = threads[key];
      var latest = t.messages[0];
      var open = t.messages.filter(function (m) { return !m.handled; }).length;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thread-btn';
      btn.setAttribute('aria-pressed', String(key === activeKey));

      var name = document.createElement('span');
      name.className = 'thread-name';
      name.textContent = t.name;
      var meta = document.createElement('span');
      meta.className = 'thread-meta';
      meta.textContent = [t.email, open + ' open', timeLeft(latest, now)].filter(Boolean).join(' · ');

      btn.append(name, meta);
      btn.addEventListener('click', function () {
        activeKey = key;
        var cur = new Date();
        renderThreads(cur);
        renderThread(cur);
      });
      var li = document.createElement('li');
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function renderThread(now) {
    var chat = $('messages');
    chat.replaceChildren();
    var t = threads[activeKey];
    if (!t) {
      $('threadTitle').textContent = 'No conversation selected';
      $('threadMeta').textContent = '';
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Messages sent through the storefront Help widget appear here.';
      chat.appendChild(empty);
      return;
    }
    $('threadTitle').textContent = t.name;
    $('threadMeta').textContent = t.email + ' · Reply directly from your email client';
    t.messages.slice().reverse().forEach(function (row) { chat.appendChild(buildBubble(row, now)); });
  }

  function buildBubble(row, now) {
    var item = document.createElement('article');
    item.className = 'bubble' + (row.handled ? ' is-handled' : '');

    var rawMsg = String(row.message || '');
    var isAgentReq = rawMsg.indexOf(AGENT_MARKER) === 0;
    var cleanMsg = isAgentReq ? rawMsg.slice(AGENT_MARKER.length).trim() : rawMsg;

    var head = document.createElement('header');
    head.className = 'bubble-head';
    var when = document.createElement('time');
    when.dateTime = row.created_at;
    when.textContent = formatNY(row.created_at);
    var badges = document.createElement('span');
    badges.style.display = 'inline-flex';
    badges.style.gap = '6px';
    badges.style.alignItems = 'center';
    if (isAgentReq) {
      var agentBadge = document.createElement('span');
      agentBadge.className = 'bubble-status';
      agentBadge.style.background = '#DBEAFE';
      agentBadge.style.color = '#1D4ED8';
      agentBadge.style.borderColor = '#BFDBFE';
      agentBadge.textContent = 'Live agent';
      badges.appendChild(agentBadge);
    }
    var status = document.createElement('span');
    status.className = 'bubble-status';
    status.textContent = row.handled ? 'Handled' : 'Open';
    badges.appendChild(status);
    head.append(when, badges);

    var body = document.createElement('p');
    body.className = 'bubble-text';
    body.textContent = cleanMsg;

    var foot = document.createElement('footer');
    foot.className = 'bubble-foot';
    var details = document.createElement('span');
    details.className = 'bubble-details';
    details.textContent = timeLeft(row, now);
    foot.appendChild(details);

    if ((row.message || '').length > 160) {
      body.classList.add('is-clamped');
      var more = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost small', textContent: 'Show full' });
      more.addEventListener('click', function () {
        var collapsed = body.classList.toggle('is-clamped');
        more.textContent = collapsed ? 'Show full' : 'Show less';
      });
      foot.appendChild(more);
    }

    var toggle = Object.assign(document.createElement('button'), {
      type: 'button', className: 'ghost small', textContent: row.handled ? 'Reopen' : 'Mark handled'
    });
    toggle.addEventListener('click', async function () {
      var res = await sb.from('support_messages').update({ handled: !row.handled }).eq('id', row.id);
      if (res.error) setMsg('msgsMsg', 'Update failed: ' + res.error.message, 'err');
      else loadMessages();
    });

    var del = Object.assign(document.createElement('button'), { type: 'button', className: 'danger small', textContent: 'Delete' });
    armDeleteButton(del, 'Delete', async function () {
      var res = await sb.from('support_messages').delete().eq('id', row.id);
      if (res.error) setMsg('msgsMsg', 'Delete failed: ' + res.error.message, 'err');
      else loadMessages();
    });

    foot.append(toggle, del);
    item.append(head, body, foot);
    return item;
  }

  $('msgsRefresh').addEventListener('click', loadMessages);
  if ($('ordersRefresh')) $('ordersRefresh').addEventListener('click', loadMessages);
  if ($('orderStatusFilter')) $('orderStatusFilter').addEventListener('change', renderOrders);
  if ($('commerceForm')) {
    $('commerceForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      $('commerceSave').disabled = true;
      var nextSettings = Object.assign({}, currentSettings, { commerce: readCommerce() });
      var r = await persistSettings(nextSettings);
      $('commerceSave').disabled = false;
      setMsg('commerceMsg', r.error ? 'Save failed: ' + r.error.message : 'Tax & shipping rates saved.', r.error ? 'err' : 'ok');
    });
  }
  if ($('promosRefresh')) $('promosRefresh').addEventListener('click', loadMessages);
  if ($('promoSettingsForm')) {
    $('promoSettingsForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      $('promoSettingsSave').disabled = true;
      var nextSettings = Object.assign({}, currentSettings, { promos: readPromos() });
      var r = await persistSettings(nextSettings);
      $('promoSettingsSave').disabled = false;
      if (!r.error) renderPromoQueue();
      setMsg('promoSettingsMsg', r.error ? 'Save failed: ' + r.error.message : 'Reward & popup settings saved.', r.error ? 'err' : 'ok');
    });
  }

  /* ---------- Inventory Items + Multi-Marketplace Offers ---------- */
  function itemPayload(imageUrl) {
    return {
      sku: $('sku').value.trim(),
      title: $('title').value.trim(),
      price: Number($('price').value),
      quantity: Number($('quantity').value),
      condition: $('condition').value,
      platform: $('platform').value,
      description: $('description').value.trim(),
      image_url: imageUrl || null,
      source_url: $('source_url').value.trim() || null,
      affiliate_url: $('affiliate_url').value.trim() || null,
      stripe_link: $('stripe_link').value.trim() || null,
      published: $('published').value === 'true',
      updated_at: new Date().toISOString()
    };
  }

  function readOfferForSku() {
    var cleanPrice = function (id) {
      var v = $(id).value.trim();
      return v === '' ? null : Number(v);
    };
    return {
      ebayUrl: $('affiliate_url').value.trim(),
      ebayPrice: cleanPrice('ebay_price'),
      amazonUrl: $('amazon_url').value.trim(),
      amazonPrice: cleanPrice('amazon_price'),
      walmartUrl: $('walmart_url').value.trim(),
      walmartPrice: cleanPrice('walmart_price')
    };
  }

  function resetItemForm() {
    $('productForm').reset();
    $('editId').value = '';
    $('formTitle').textContent = 'Add inventory item';
    $('saveBtn').textContent = 'Add item';
    setMsg('formMsg', '', '');
  }

  async function optimizeImageFile(file) {
    // Keep original aspect ratio and exact natural colors (zero crop, zero filters)
    if (!file || !/^image\//i.test(file.type || '')) return file;
    if (file.type === 'image/svg+xml' || file.type === 'image/gif') return file;
    if (file.size < 180 * 1024 && /image\/(jpeg|webp)/i.test(file.type)) return file;
    return new Promise(function (resolve) {
      var img = new Image();
      var objUrl = URL.createObjectURL(file);
      img.onload = function () {
        URL.revokeObjectURL(objUrl);
        var maxEdge = 1600;
        var w = img.naturalWidth || img.width;
        var h = img.naturalHeight || img.height;
        if (!w || !h) { resolve(file); return; }
        var scale = Math.min(1, maxEdge / Math.max(w, h));
        var outW = Math.max(1, Math.round(w * scale));
        var outH = Math.max(1, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        var ctx = canvas.getContext('2d');
        if (!ctx) { resolve(file); return; }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, outW, outH);
        ctx.drawImage(img, 0, 0, outW, outH);
        canvas.toBlob(function (blob) {
          if (!blob || (blob.size >= file.size && /image\/(jpeg|webp)/i.test(file.type))) {
            resolve(file);
            return;
          }
          resolve(new File([blob], (file.name.replace(/\.[^.]+$/, '') || 'photo') + '.jpg', { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.85);
      };
      img.onerror = function () {
        URL.revokeObjectURL(objUrl);
        resolve(file);
      };
      img.src = objUrl;
    });
  }

  async function uploadPhoto() {
    var rawFile = $('imageFile').files[0];
    if (!rawFile) return $('image_url').value.trim() || null;
    var file = await optimizeImageFile(rawFile);
    var safeName = $('sku').value.trim().replace(/[^a-z0-9-_]/gi, '-') || 'item';
    var ext = file.type === 'image/jpeg' ? 'jpg' : ((file.name.split('.').pop() || 'jpg').toLowerCase());
    var path = safeName + '-' + Date.now() + '.' + ext;
    var res = await sb.storage.from(BUCKET).upload(path, file, {
      cacheControl: '31536000',
      contentType: file.type || 'image/jpeg',
      upsert: false
    });
    if (res.error) throw res.error;
    return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  $('resetBtn').addEventListener('click', resetItemForm);

  $('productForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var id = $('editId').value;
    var sku = $('sku').value.trim();
    $('saveBtn').disabled = true;
    setMsg('formMsg', 'Saving item...', '');
    try {
      var imageUrl = await uploadPhoto();
      var res = id
        ? await sb.from('products').update(itemPayload(imageUrl)).eq('id', id)
        : await sb.from('products').insert(itemPayload(imageUrl));
      if (res.error) throw res.error;

      // Save multi-marketplace offers in store_settings.settings.marketplaceOffers[sku]
      var offersMap = Object.assign({}, currentSettings.marketplaceOffers || {});
      var offerData = readOfferForSku();
      var hasOffer = offerData.ebayUrl || offerData.amazonUrl || offerData.walmartUrl ||
        offerData.ebayPrice !== null || offerData.amazonPrice !== null || offerData.walmartPrice !== null;
      if (hasOffer) offersMap[sku] = offerData;
      else delete offersMap[sku];

      var nextSettings = Object.assign({}, currentSettings, { marketplaceOffers: offersMap });
      var sRes = await persistSettings(nextSettings);
      if (sRes.error) throw sRes.error;

      resetItemForm();
      setMsg('formMsg', id ? 'Item and partner offers updated.' : 'Item added to store.', 'ok');
      await loadRows();
    } catch (err) {
      setMsg('formMsg', 'Error: ' + err.message, 'err');
    } finally {
      $('saveBtn').disabled = false;
    }
  });

  async function loadRows() {
    var res = await sb.from('products').select('*').order('created_at', { ascending: false });
    if (res.error) { setMsg('formMsg', 'Could not load items: ' + res.error.message, 'err'); return; }
    allProducts = res.data || [];
    renderItemsTable();
    if (window.AsaegStudioBuilder && window.__studioReady) {
      window.AsaegStudioBuilder.refresh();
    }
  }

  function partnerSummary(row) {
    var offers = (currentSettings.marketplaceOffers && currentSettings.marketplaceOffers[row.sku]) || {};
    var names = [];
    if (offers.ebayUrl || row.affiliate_url) names.push('eBay');
    if (offers.amazonUrl) names.push('Amazon');
    if (offers.walmartUrl) names.push('Walmart');
    return names.length ? names.join(' · ') : 'Direct only';
  }

  function renderItemsTable() {
    var tbody = $('rows');
    tbody.replaceChildren();
    var q = ($('itemSearch').value || '').trim().toLowerCase();
    var filter = $('itemFilter').value || 'all';

    var list = allProducts.filter(function (row) {
      if (filter === 'live' && !row.published) return false;
      if (filter === 'hidden' && row.published) return false;
      if (filter === 'out' && Number(row.quantity) > 0) return false;
      if (q && [row.sku, row.title, row.condition, row.platform].join(' ').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });

    $('itemsCount').textContent = list.length + ' of ' + allProducts.length + (allProducts.length === 1 ? ' item' : ' items');

    if (!list.length) {
      var tr = document.createElement('tr');
      var td = document.createElement('td');
      td.colSpan = 9;
      td.className = 'hint';
      td.style.padding = '24px';
      td.style.textAlign = 'center';
      td.textContent = allProducts.length ? 'No items match your filter.' : 'No items yet. Add your first item above.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    list.forEach(function (row) {
      var tr = document.createElement('tr');
      var pic = document.createElement('td');
      if (row.image_url) {
        var img = document.createElement('img');
        img.className = 'thumb';
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.loading = 'lazy';
        img.decoding = 'async';
        var retried = false;
        img.onerror = function () {
          if (!retried) {
            retried = true;
            img.referrerPolicy = 'strict-origin-when-cross-origin';
            img.src = row.image_url;
            return;
          }
          var fb = document.createElement('div');
          fb.className = 'thumb-fallback';
          fb.textContent = (row.title || 'A').charAt(0).toUpperCase();
          if (img.parentNode) img.parentNode.replaceChild(fb, img);
        };
        img.src = row.image_url;
        pic.appendChild(img);
      } else {
        var fb = document.createElement('div');
        fb.className = 'thumb-fallback';
        fb.textContent = (row.title || 'A').charAt(0).toUpperCase();
        pic.appendChild(fb);
      }
      var mediaInfo = (currentSettings.productMedia && currentSettings.productMedia[row.sku]) || null;
      var mediaLabel = window.AsaegStudioBuilder ? window.AsaegStudioBuilder.summarizeMedia(mediaInfo) : '1 photo';

      tr.appendChild(pic);
      tr.appendChild(cell(row.sku, 'mono'));
      tr.appendChild(cell(row.title));
      tr.appendChild(cell('$' + Number(row.price).toFixed(2), 'num'));
      tr.appendChild(cell(row.quantity, 'num'));
      tr.appendChild(cell(mediaLabel, mediaInfo ? 'tone-good' : ''));
      tr.appendChild(cell(partnerSummary(row)));
      tr.appendChild(cell(row.published ? 'Live' : 'Hidden', row.published ? 'tone-good' : ''));

      var actions = document.createElement('td');
      var wrap = document.createElement('div');
      wrap.className = 'row-actions';
      var studioBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost small', textContent: '3D' });
      studioBtn.title = 'Open 3D & Angles Studio for ' + row.sku;
      studioBtn.addEventListener('click', function () {
        if (window.AsaegStudioBuilder) window.AsaegStudioBuilder.openSku(row.sku);
      });
      var edit = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost small', textContent: 'Edit' });
      edit.addEventListener('click', function () { fillItemForm(row); });
      var del = Object.assign(document.createElement('button'), { type: 'button', className: 'danger small', textContent: 'Delete' });
      armDeleteButton(del, 'Delete', async function () {
        var res = await sb.from('products').delete().eq('id', row.id);
        if (res.error) setMsg('formMsg', 'Delete failed: ' + res.error.message, 'err');
        else loadRows();
      });
      wrap.append(studioBtn, edit, del);
      actions.appendChild(wrap);
      tr.appendChild(actions);
      tbody.appendChild(tr);
    });
  }

  function fillItemForm(row) {
    var offers = (currentSettings.marketplaceOffers && currentSettings.marketplaceOffers[row.sku]) || {};
    $('editId').value = row.id;
    $('sku').value = row.sku;
    $('title').value = row.title;
    $('price').value = row.price;
    $('quantity').value = row.quantity;
    $('condition').value = row.condition || 'New';
    $('platform').value = row.platform || 'Other';
    $('image_url').value = row.image_url || '';
    $('source_url').value = row.source_url || '';
    $('affiliate_url').value = offers.ebayUrl || row.affiliate_url || '';
    $('ebay_price').value = offers.ebayPrice != null ? offers.ebayPrice : '';
    $('amazon_url').value = offers.amazonUrl || '';
    $('amazon_price').value = offers.amazonPrice != null ? offers.amazonPrice : '';
    $('walmart_url').value = offers.walmartUrl || '';
    $('walmart_price').value = offers.walmartPrice != null ? offers.walmartPrice : '';
    $('stripe_link').value = row.stripe_link || '';
    $('published').value = String(row.published);
    $('description').value = row.description || '';
    $('imageFile').value = '';
    $('formTitle').textContent = 'Edit ' + row.sku;
    $('saveBtn').textContent = 'Save changes';
    setMsg('formMsg', '', '');
    $('items').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('itemSearch').addEventListener('input', renderItemsTable);
  $('itemFilter').addEventListener('change', renderItemsTable);

  /* ---------- Visitors & Analytics + SVG Bar Chart ---------- */
  var TARGETS = { visitsPerDay: 5, clicksPerDay: 2, avgSeconds: 60 };
  var NY_ZONE = 'America/New_York';
  var nyDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: NY_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
  var nyStampFormat = new Intl.DateTimeFormat('en-US', { timeZone: NY_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  var dayLabelFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  var shortDayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'numeric', day: 'numeric' });
  var KIND_LABELS = {
    view: 'Page view', section: 'Section read', time: 'Time on page', link: 'Link / referral click',
    buy: 'Buy click', checkout: 'Checkout started', support: 'Support message'
  };
  var SOURCE_LABELS = { direct: 'Direct', internal: 'Internal' };
  var CLICK_KINDS = ['link', 'buy', 'checkout', 'support'];

  function toneFor(value, goodAt, lowBelow) {
    if (value >= goodAt) return 'good';
    if (value < lowBelow) return 'bad';
    return '';
  }
  function formatNY(value) { var d = new Date(value); return isNaN(d) ? '' : nyStampFormat.format(d); }
  function durationText(total) { var s = Math.round(total); return Math.floor(s / 60) + 'm ' + (s % 60) + 's'; }
  function tally(list, keyFn) {
    var map = {};
    list.forEach(function (item) { var k = keyFn(item); map[k] = (map[k] || 0) + 1; });
    return map;
  }
  function topEntries(map, limit) {
    return Object.keys(map).map(function (k) { return [k, map[k]]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, limit);
  }
  function nyMidnightFor(ymd) {
    var guess = new Date(ymd + 'T00:00:00Z');
    var parts = new Intl.DateTimeFormat('en-US', { timeZone: NY_ZONE, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess);
    var hour = Number(parts.find(function (p) { return p.type === 'hour'; }).value);
    var minute = Number(parts.find(function (p) { return p.type === 'minute'; }).value);
    var shownMinutes = hour * 60 + minute;
    var offsetMinutes = shownMinutes >= 720 ? shownMinutes - 1440 : shownMinutes;
    return new Date(guess.getTime() - offsetMinutes * 60000).toISOString();
  }
  function nyTodayYmd() { return nyDayFormat.format(new Date()); }
  function nextDayYmd(ymd) { return new Date(new Date(ymd + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10); }

  function renderStats(pairs) {
    var host = $('stats');
    host.replaceChildren();
    pairs.forEach(function (pair) {
      var box = document.createElement('div');
      box.className = 'stat';
      var label = document.createElement('div');
      label.className = 'stat-label';
      label.textContent = pair[0];
      var num = document.createElement('div');
      num.className = 'stat-num' + (pair[2] ? ' ' + pair[2] : '');
      num.textContent = typeof pair[1] === 'number' ? pair[1].toLocaleString('en-US') : String(pair[1]);
      box.append(label, num);
      host.appendChild(box);
    });
  }

  function renderDailyChart(series) {
    var host = $('dailyChart');
    host.replaceChildren();
    if (!series.length) return;
    var max = Math.max.apply(null, series.map(function (d) { return d.count; }).concat([1]));
    var svgNS = 'http://www.w3.org/2000/svg';
    var w = 680;
    var h = 148;
    var padX = 20;
    var padTop = 16;
    var padBot = 28;
    var chartW = w - padX * 2;
    var chartH = h - padTop - padBot;
    var barGap = 8;
    var barW = Math.max(8, (chartW - barGap * (series.length - 1)) / series.length);

    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('class', 'bar-chart');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Daily visits chart');

    var baseline = document.createElementNS(svgNS, 'line');
    baseline.setAttribute('x1', String(padX));
    baseline.setAttribute('x2', String(w - padX));
    baseline.setAttribute('y1', String(padTop + chartH));
    baseline.setAttribute('y2', String(padTop + chartH));
    baseline.setAttribute('stroke', '#E2E8F0');
    svg.appendChild(baseline);

    series.forEach(function (d, idx) {
      var x = padX + idx * (barW + barGap);
      var bh = Math.max(d.count > 0 ? 4 : 1, (d.count / max) * chartH);
      var y = padTop + chartH - bh;

      var rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', x.toFixed(1));
      rect.setAttribute('y', y.toFixed(1));
      rect.setAttribute('width', barW.toFixed(1));
      rect.setAttribute('height', bh.toFixed(1));
      rect.setAttribute('rx', '4');
      rect.setAttribute('fill', d.count > 0 ? '#1D4ED8' : '#E2E8F0');
      var title = document.createElementNS(svgNS, 'title');
      title.textContent = d.label + ': ' + d.count + ' visits';
      rect.appendChild(title);
      svg.appendChild(rect);

      var tx = document.createElementNS(svgNS, 'text');
      tx.setAttribute('x', (x + barW / 2).toFixed(1));
      tx.setAttribute('y', String(h - 8));
      tx.setAttribute('text-anchor', 'middle');
      tx.setAttribute('fill', '#64748B');
      tx.setAttribute('font-size', '10');
      tx.setAttribute('font-family', 'IBM Plex Mono, monospace');
      tx.textContent = shortDayFormat.format(new Date(d.ymd + 'T12:00:00Z'));
      svg.appendChild(tx);
    });

    host.appendChild(svg);
  }

  function renderTable(id, headers, rows, numericCols) {
    var host = $(id);
    host.replaceChildren();
    if (!rows.length) {
      var empty = document.createElement('p');
      empty.className = 'hint';
      empty.style.padding = '16px';
      empty.textContent = 'No events recorded for this period yet.';
      host.appendChild(empty);
      return;
    }
    var table = document.createElement('table');
    var thead = document.createElement('thead');
    var trH = document.createElement('tr');
    headers.forEach(function (h, i) {
      var th = document.createElement('th');
      th.textContent = h;
      if (numericCols && numericCols.indexOf(i) !== -1) th.className = 'num';
      trH.appendChild(th);
    });
    thead.appendChild(trH);

    var tbody = document.createElement('tbody');
    rows.forEach(function (vals) {
      var tr = document.createElement('tr');
      vals.forEach(function (v, i) {
        var cls = (numericCols && numericCols.indexOf(i) !== -1) ? 'num' : '';
        tr.appendChild(cell(v, cls));
      });
      tbody.appendChild(tr);
    });
    table.append(thead, tbody);
    host.appendChild(table);
  }

  async function loadVisitors() {
    var range = $('rangeDays').value;
    var isToday = range === 'today';
    var isCustom = range === 'custom';
    var customYmd = $('customDay').value;
    if (isCustom && !customYmd) { setMsg('analyticsMsg', 'Select a day from the calendar.', ''); return; }
    var days = isToday || isCustom ? 1 : (Number(range) || 30);
    var since = isCustom
      ? nyMidnightFor(customYmd)
      : (isToday ? nyMidnightFor(nyTodayYmd()) : new Date(Date.now() - days * 86400000).toISOString());
    var until = isCustom ? nyMidnightFor(nextDayYmd(customYmd)) : null;

    setMsg('analyticsMsg', 'Loading events...', '');
    var query = sb.from('site_events').select('*').gte('created_at', since);
    if (until) query = query.lt('created_at', until);
    var res = await query.order('created_at', { ascending: false }).limit(5000);
    if (res.error) { setMsg('analyticsMsg', 'Could not load visitor data: ' + res.error.message, 'err'); return; }

    var rows = res.data || [];
    setMsg('analyticsMsg', '', '');

    var views = rows.filter(function (r) { return r.kind === 'view'; });
    var clicks = rows.filter(function (r) { return CLICK_KINDS.indexOf(r.kind) !== -1; });
    var totalSeconds = rows.filter(function (r) { return r.kind === 'time'; }).reduce(function (sum, r) { return sum + (r.seconds || 0); }, 0);
    var buys = rows.filter(function (r) { return r.kind === 'buy'; }).length;
    var checkouts = rows.filter(function (r) { return r.kind === 'checkout'; }).length;
    var avgSeconds = views.length ? totalSeconds / views.length : 0;

    renderStats([
      ['Visits', views.length, toneFor(views.length, TARGETS.visitsPerDay * days, TARGETS.visitsPerDay * days / 2)],
      ['Clicks & referrals', clicks.length, toneFor(clicks.length, TARGETS.clicksPerDay * days, TARGETS.clicksPerDay * days / 2)],
      ['Buy intent', buys, toneFor(buys, 1, 1)],
      ['Checkouts started', checkouts, toneFor(checkouts, 1, 1)],
      ['Avg. visit time', durationText(avgSeconds), toneFor(avgSeconds, TARGETS.avgSeconds, TARGETS.avgSeconds / 3)]
    ]);

    var perDay = tally(views, function (r) { return nyDayFormat.format(new Date(r.created_at)); });
    var chartDays = Math.min(days, 14);
    var series = [];
    var dailyRows = [];
    for (var i = 0; i < chartDays; i++) {
      var ymd = nyDayFormat.format(new Date(Date.now() - i * 86400000));
      var lbl = dayLabelFormat.format(new Date(ymd + 'T12:00:00Z'));
      var c = perDay[ymd] || 0;
      dailyRows.push([lbl, c]);
      series.unshift({ ymd: ymd, label: lbl, count: c });
    }
    renderDailyChart(series);
    renderTable('daily', ['Day', 'Visits'], dailyRows, [1]);

    renderTable('sources', ['Source', 'Visits'],
      topEntries(tally(views, function (r) { return r.source || 'direct'; }), 10)
        .map(function (e) { return [SOURCE_LABELS[e[0]] || e[0], e[1]]; }), [1]);

    var secTotals = {};
    rows.forEach(function (r) {
      if (r.kind !== 'section') return;
      var s = secTotals[r.name] || (secTotals[r.name] = { seconds: 0, count: 0 });
      s.seconds += r.seconds || 0;
      s.count += 1;
    });
    renderTable('sections', ['Section', 'Total', 'Avg'],
      Object.keys(secTotals).sort(function (a, b) { return secTotals[b].seconds - secTotals[a].seconds; })
        .map(function (name) { return [name, durationText(secTotals[name].seconds), durationText(secTotals[name].seconds / secTotals[name].count)]; }), [1, 2]);

    renderTable('clicks', ['Action / link', 'Clicks'],
      topEntries(tally(clicks, function (r) { return (KIND_LABELS[r.kind] || r.kind) + ': ' + r.name; }), 12), [1]);

    renderTable('recent', ['When (ET)', 'Event', 'Detail', 'Seconds', 'Source'],
      rows.slice(0, 25).map(function (r) {
        return [formatNY(r.created_at), KIND_LABELS[r.kind] || r.kind, r.name, r.seconds == null ? '—' : r.seconds, SOURCE_LABELS[r.source] || r.source || 'Direct'];
      }), [3]);

    // Live active counter (events within last 10 minutes)
    var tenMinAgo = Date.now() - 10 * 60 * 1000;
    var activeEvents = rows.filter(function (r) { return new Date(r.created_at).getTime() >= tenMinAgo; });
    var liveNowEl = $('liveNowText');
    if (liveNowEl) {
      var activeViews = activeEvents.filter(function (r) { return r.kind === 'view'; }).length;
      liveNowEl.textContent = (activeViews || (activeEvents.length ? 1 : 0)) + ' active now';
    }

    renderSectionHeat(secTotals);
    renderActivityHeatmap(rows);
  }

  function renderSectionHeat(secTotals) {
    var host = $('sectionHeat');
    if (!host) return;
    host.replaceChildren();
    var entries = Object.keys(secTotals).map(function (name) {
      return { name: name, seconds: secTotals[name].seconds };
    }).sort(function (a, b) { return b.seconds - a.seconds; });

    if (!entries.length) {
      var empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'Section reading heat appears automatically as shoppers scroll your storefront.';
      host.appendChild(empty);
      return;
    }

    var totalAll = entries.reduce(function (s, e) { return s + e.seconds; }, 0) || 1;
    var maxSec = entries[0].seconds || 1;
    var labels = {
      top: 'Hero', featured: 'Featured', shop: 'Shop Catalog', marketplaces: 'Marketplaces',
      how: 'How It Works', conditions: 'Condition Guide', 'faq-summary': 'FAQ & Policies',
      newsletter: 'Rewards & Email', returns: 'FAQ Returns', shipping: 'FAQ Shipping',
      orders: 'FAQ Orders', policies: 'Full Policies', faqDeals: 'FAQ Deals'
    };

    entries.slice(0, 7).forEach(function (e) {
      var row = document.createElement('div');
      row.className = 'heat-row';
      var lbl = document.createElement('span');
      lbl.className = 'heat-name';
      lbl.textContent = labels[e.name] || e.name;
      var track = document.createElement('div');
      track.className = 'heat-track';
      var fill = document.createElement('div');
      fill.className = 'heat-fill';
      fill.style.width = Math.max(4, Math.round((e.seconds / maxSec) * 100)) + '%';
      track.appendChild(fill);
      var val = document.createElement('span');
      val.className = 'heat-val';
      val.textContent = durationText(e.seconds) + ' · ' + Math.round((e.seconds / totalAll) * 100) + '%';
      row.append(lbl, track, val);
      host.appendChild(row);
    });
  }

  function renderActivityHeatmap(rows) {
    var host = $('activityHeatmap');
    if (!host) return;
    host.replaceChildren();
    var dayOrder = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    var counts = [];
    for (var d = 0; d < 7; d++) counts.push(new Array(24).fill(0));
    var fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hour12: false });
    rows.forEach(function (r) {
      var dt = new Date(r.created_at);
      if (isNaN(dt)) return;
      var parts = fmt.formatToParts(dt);
      var wd = '';
      var hr = 0;
      parts.forEach(function (p) {
        if (p.type === 'weekday') wd = p.value;
        if (p.type === 'hour') hr = parseInt(p.value, 10) % 24;
      });
      var di = dayOrder.indexOf(wd);
      if (di >= 0 && hr >= 0 && hr < 24) counts[di][hr] += 1;
    });

    var max = 0;
    for (var r = 0; r < 7; r++) {
      for (var c = 0; c < 24; c++) {
        if (counts[r][c] > max) max = counts[r][c];
      }
    }

    var grid = document.createElement('div');
    grid.className = 'hm-grid';
    grid.appendChild(document.createElement('span'));
    for (var h = 0; h < 24; h++) {
      var hl = document.createElement('span');
      hl.className = 'hm-hr-lbl';
      hl.textContent = (h % 3 === 0) ? (h === 0 ? '12a' : (h < 12 ? h + 'a' : (h === 12 ? '12p' : (h - 12) + 'p'))) : '';
      grid.appendChild(hl);
    }

    dayOrder.forEach(function (dayName, di) {
      var dl = document.createElement('span');
      dl.className = 'hm-day-lbl';
      dl.textContent = dayName;
      grid.appendChild(dl);
      for (var hr = 0; hr < 24; hr++) {
        var val = counts[di][hr];
        var cellEl = document.createElement('div');
        var lvl = '';
        if (val > 0 && max > 0) {
          var ratio = val / max;
          lvl = ratio > 0.72 ? ' l4' : (ratio > 0.45 ? ' l3' : (ratio > 0.2 ? ' l2' : ' l1'));
        }
        cellEl.className = 'hm-cell' + lvl;
        cellEl.title = dayName + ' ' + (hr === 0 ? '12am' : (hr < 12 ? hr + 'am' : (hr === 12 ? '12pm' : (hr - 12) + 'pm'))) + ' ET: ' + val + ' events';
        grid.appendChild(cellEl);
      }
    });
    host.appendChild(grid);
  }

  /* ---------- Live Two-Way Shopper Chat Console (CEO / Admin Replies) ---------- */
  var liveSessions = [];
  var activeLiveId = null;
  var lastLiveMsgKey = '';

  function updateLiveBadges() {
    var waitingCount = liveSessions.filter(function (s) { return s.status === 'waiting'; }).length;
    var navBadge = $('inboxNavBadge');
    if (navBadge) {
      navBadge.hidden = waitingCount === 0;
      navBadge.textContent = String(waitingCount);
    }
    var topPing = $('liveChatPingTop');
    if (topPing) {
      topPing.hidden = waitingCount === 0;
      topPing.textContent = waitingCount + (waitingCount === 1 ? ' live chat waiting' : ' live chats waiting');
    }
  }

  function updateActiveChatHeader(active) {
    var head = $('liveActiveHead');
    if (!head) return;
    if (!active) { head.hidden = true; return; }
    head.hidden = false;
    if ($('liveActiveName')) $('liveActiveName').textContent = active.visitor_name || 'Visitor';
    if ($('liveActiveEmail')) $('liveActiveEmail').textContent = active.visitor_email || '';
    var mail = $('liveActiveMail');
    if (mail) {
      mail.hidden = !active.visitor_email;
      mail.href = 'mailto:' + encodeURIComponent(active.visitor_email || '') + '?subject=' + encodeURIComponent('Re: Your Asaeg-o live chat');
    }
    var pg = $('liveActivePage');
    if (pg) {
      var raw = String(active.page_url || '').trim();
      var ok = /^https?:\/\//i.test(raw);
      pg.hidden = !ok;
      if (ok) pg.href = raw;
    }
  }

  async function loadLiveChats() {
    var listEl = $('liveSessionList');
    if (!listEl) return;
    try {
      var res = await sb.from('live_chat_sessions')
        .select('*')
        .order('updated_at', { ascending: false })
        .limit(40);
      if (res.error) {
        var hint = $('liveChatHint');
        if (hint) hint.textContent = 'Run Supabase Section 9 SQL to activate real-time two-way shopper chat replies.';
        listEl.replaceChildren();
        updateLiveBadges();
        return;
      }
      liveSessions = res.data || [];
      updateLiveBadges();
      if (!liveSessions.length) activeLiveId = null;
      else if (!activeLiveId || !liveSessions.some(function (s) { return s.id === activeLiveId; })) {
        activeLiveId = liveSessions[0].id;
      }
      renderLiveSessionList();
      if (activeLiveId) await loadLiveMessages(activeLiveId, false);
      else updateActiveChatHeader(null);
    } catch (_) {}
  }

  function renderLiveSessionList() {
    var listEl = $('liveSessionList');
    if (!listEl) return;
    listEl.replaceChildren();
    var quickBtns = document.querySelectorAll('.live-quick-btn');
    if (!liveSessions.length) {
      var liE = document.createElement('li');
      liE.className = 'hint';
      liE.style.padding = '12px 6px';
      liE.textContent = 'No live chat requests yet. Waiting shoppers appear here immediately.';
      listEl.appendChild(liE);
      if ($('liveReplyInput')) $('liveReplyInput').disabled = true;
      if ($('liveReplySend')) $('liveReplySend').disabled = true;
      if ($('liveChatCloseBtn')) $('liveChatCloseBtn').hidden = true;
      quickBtns.forEach(function (b) { b.disabled = true; });
      updateActiveChatHeader(null);
      return;
    }

    liveSessions.forEach(function (s) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'live-item';
      btn.setAttribute('aria-pressed', String(s.id === activeLiveId));

      var top = document.createElement('div');
      top.className = 'live-item-top';
      var nameSpan = document.createElement('span');
      nameSpan.textContent = s.visitor_name || 'Visitor';
      var badge = document.createElement('span');
      badge.className = 'live-badge ' + (s.status || 'waiting');
      badge.textContent = s.status === 'active' ? 'Joined' : (s.status === 'closed' ? 'Closed' : 'Waiting');
      top.append(nameSpan, badge);

      var sub = document.createElement('span');
      sub.className = 'hint';
      sub.style.fontSize = '11px';
      sub.textContent = s.visitor_email || '';

      btn.append(top, sub);
      btn.addEventListener('click', function () {
        activeLiveId = s.id;
        lastLiveMsgKey = '';
        renderLiveSessionList();
        loadLiveMessages(s.id, true);
      });
      li.appendChild(btn);
      listEl.appendChild(li);
    });
  }

  async function loadLiveMessages(sessionId, forceRender) {
    var box = $('liveMessages');
    if (!box) return;
    var active = liveSessions.find(function (s) { return s.id === sessionId; });
    if ($('liveReplyInput')) $('liveReplyInput').disabled = !active;
    if ($('liveReplySend')) $('liveReplySend').disabled = !active;
    if ($('liveChatCloseBtn')) $('liveChatCloseBtn').hidden = !active || active.status === 'closed';
    document.querySelectorAll('.live-quick-btn').forEach(function (b) { b.disabled = !active; });
    updateActiveChatHeader(active);

    var res = await sb.from('live_chat_messages')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (res.error) return;

    var msgs = (res.data || []).slice().reverse();
    var msgKey = sessionId + ':' + msgs.length + ':' + (msgs.length ? msgs[msgs.length - 1].id : '');
    if (!forceRender && msgKey === lastLiveMsgKey) return;
    lastLiveMsgKey = msgKey;

    var wasNearBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) < 60;
    box.replaceChildren();
    if (!msgs.length) {
      var p = document.createElement('p');
      p.className = 'hint';
      p.style.margin = 'auto';
      p.textContent = 'No messages yet.';
      box.appendChild(p);
      return;
    }
    msgs.forEach(function (m) {
      var b = document.createElement('div');
      b.className = 'lm-bubble ' + (m.sender === 'admin' ? 'admin' : 'visitor');
      var meta = document.createElement('span');
      meta.className = 'lm-meta';
      meta.textContent = (m.sender_name || (m.sender === 'admin' ? 'Agent' : 'Shopper')) + ' · ' + formatNY(m.created_at);
      var txt = document.createElement('div');
      txt.textContent = m.body || '';
      b.append(meta, txt);
      box.appendChild(b);
    });
    if (forceRender || wasNearBottom) box.scrollTop = box.scrollHeight;
  }

  if ($('liveAgentName')) {
    try { $('liveAgentName').value = localStorage.getItem('asaeg_agent_name') || 'CEO'; } catch (_) {}
    $('liveAgentName').addEventListener('input', function () {
      try { localStorage.setItem('asaeg_agent_name', $('liveAgentName').value); } catch (_) {}
    });
  }
  document.querySelectorAll('.live-quick-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var inp = $('liveReplyInput');
      if (!inp || inp.disabled) return;
      inp.value = btn.dataset.quickReply || '';
      inp.focus();
    });
  });
  if ($('liveChatRefresh')) $('liveChatRefresh').addEventListener('click', loadLiveChats);
  if ($('liveChatCloseBtn')) {
    $('liveChatCloseBtn').addEventListener('click', async function () {
      if (!activeLiveId) return;
      var uRes = await sb.from('live_chat_sessions').update({ status: 'closed', updated_at: new Date().toISOString() }).eq('id', activeLiveId);
      if (uRes.error) setMsg('liveChatMsg', 'Could not close chat: ' + uRes.error.message, 'err');
      else setMsg('liveChatMsg', 'Chat marked closed.', 'ok');
      await loadLiveChats();
    });
  }
  if ($('liveReplyForm')) {
    $('liveReplyForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!activeLiveId) return;
      var input = $('liveReplyInput');
      var body = (input.value || '').trim();
      if (!body) return;
      var defaultLabel = currentAdminProfile.displayName || (currentAdminProfile.role === 'ceo' ? 'CEO' : 'Asaeg-o Team');
      var senderName = (($('liveAgentName') && $('liveAgentName').value) || defaultLabel).trim().slice(0, 40);
      var sendBtn = $('liveReplySend');
      sendBtn.disabled = true;
      setMsg('liveChatMsg', '', '');
      var ins = await sb.from('live_chat_messages').insert({
        session_id: activeLiveId,
        sender: 'admin',
        sender_name: senderName,
        body: body
      });
      if (!ins.error) {
        input.value = '';
        var patch = { status: 'active', updated_at: new Date().toISOString() };
        if (currentUserId) patch.assigned_admin_id = currentUserId;
        await sb.from('live_chat_sessions').update(patch).eq('id', activeLiveId);
        lastLiveMsgKey = '';
        setMsg('liveChatMsg', 'Reply sent live.', 'ok');
        await loadLiveChats();
        input.focus();
      } else {
        setMsg('liveChatMsg', 'Live reply failed: ' + ins.error.message, 'err');
      }
      sendBtn.disabled = false;
    });
  }

  /* ---------- Start-up ---------- */
  setupNavHighlight();
  sb.auth.onAuthStateChange(function (event) {
    if (event === 'SIGNED_OUT') show('login');
    if (event === 'SIGNED_IN' && !isAdminView()) setTimeout(enterIfAdmin, 0);
  });

  $('customDay').max = nyTodayYmd();
  $('rangeDays').addEventListener('change', function () {
    var custom = $('rangeDays').value === 'custom';
    $('customDay').hidden = !custom;
    if (custom && !$('customDay').value) $('customDay').value = nyTodayYmd();
    loadVisitors();
  });
  $('customDay').addEventListener('change', loadVisitors);
  $('analyticsRefresh').addEventListener('click', loadVisitors);

  setInterval(function () {
    if (isAdminView()) loadLiveChats();
  }, 6000);

  setInterval(function () {
    if (isAdminView()) {
      loadMessages();
      loadVisitors();
    }
  }, INBOX_REFRESH_MS);

  enterIfAdmin();
})();
