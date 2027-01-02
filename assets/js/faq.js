/* faq.js — Dedicated FAQ page bootstrapping
 * Loads live support settings & catalog from Supabase so the Help Concierge,
 * Order Tracking tab, and footer contact info stay in sync with the store.
 */
(function () {
  'use strict';

  const CONFIG = window.ASAEG_CONFIG || {};
  let clientPromise = null;
  const ROOT_PREFIX = /\/(faq|policies|track-order)(\/|$)/i.test(location.pathname) ? '../' : '';

  function $(id) { return document.getElementById(id); }

  function formatPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 10) return '+1 (' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6);
    if (digits.length === 11 && digits[0] === '1') {
      return '+1 (' + digits.slice(1, 4) + ') ' + digits.slice(4, 7) + '-' + digits.slice(7);
    }
    return String(raw || '');
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function getClient() {
    if (!CONFIG.supabaseUrl || !CONFIG.supabaseAnonKey) return null;
    if (!clientPromise) {
      clientPromise = (async () => {
        if (!window.supabase) {
          await loadScript(CONFIG.supabaseCdn || 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2');
        }
        return window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
      })().catch(() => null);
    }
    return clientPromise;
  }

  function renderFooterContact(store) {
    const host = $('footContact');
    if (!host) return;
    host.replaceChildren();
    if (store.contactEmail) {
      const a = document.createElement('a');
      a.href = 'mailto:' + store.contactEmail;
      a.textContent = store.contactEmail;
      host.appendChild(a);
    }
    const phone = store.support && store.support.phone ? String(store.support.phone).trim() : '';
    if (phone) {
      const digits = phone.replace(/\D/g, '');
      const tel = digits.length === 10 ? '+1' + digits
        : (digits.length === 11 && digits[0] === '1' ? '+' + digits : phone.replace(/[^\d+]/g, ''));
      const a = document.createElement('a');
      a.className = 'foot-phone';
      a.href = 'tel:' + tel;
      a.textContent = formatPhone(phone);
      host.appendChild(a);
    }
    if ($('footName') && store.name) $('footName').textContent = store.name;
    if ($('copyright')) {
      $('copyright').textContent = '\u00A9 ' + new Date().getFullYear() + ' ' + (store.name || 'Asaeg-o Store') + '. All rights reserved.';
    }
  }

  function bindTriggers() {
    document.querySelectorAll('[data-open-support]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-open-support');
        if (mode === 'track' && window.AsaegSupport && window.AsaegSupport.openTrack) {
          window.AsaegSupport.openTrack();
          return;
        }
        const fab = $('supportFab');
        if (fab) fab.click();
      });
    });

    if (location.hash) {
      const target = document.getElementById(location.hash.slice(1));
      if (target) {
        if (target.tagName === 'DETAILS') target.open = true;
        const parentGroup = target.closest('.faq-group');
        if (parentGroup) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
    }
  }

  function resolveCrossPageHashLinks() {
    // Allow chatbot links like #policy-returns or #shop to navigate back to index.html cleanly
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a) return;
      const href = a.getAttribute('href');
      if (!href || href === '#') return;
      const id = href.slice(1);
      if (document.getElementById(id)) return;
      if (['shop', 'marketplaces', 'how', 'conditions', 'policies', 'policy-returns', 'policy-shipping', 'policy-damaged', 'policy-cancel', 'policy-condition', 'policy-privacy', 'policy-terms', 'featured', 'newsletter'].includes(id)) {
        e.preventDefault();
        if (id.indexOf('policy-') === 0 || id === 'policies') {
          location.href = ROOT_PREFIX + 'policies/#' + id;
        } else {
          location.href = ROOT_PREFIX + href;
        }
      }
    });
  }

  function renderPopularDeals(products) {
    const section = $('faqDeals');
    const grid = $('faqDealsGrid');
    if (!section || !grid) return;
    const inStock = (products || []).filter((p) => p.quantity > 0).slice(0, 4);
    if (!inStock.length) {
      section.hidden = true;
      return;
    }
    grid.replaceChildren();
    inStock.forEach((p) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'faq-deal-card';
      a.href = ROOT_PREFIX + '?item=' + encodeURIComponent(p.id);

      const media = document.createElement('div');
      media.className = 'faq-deal-media';
      const img = document.createElement('img');
      img.src = p.image || (ROOT_PREFIX + 'assets/icons/icon.svg');
      img.alt = p.title || 'Item photo';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => { img.onerror = null; img.src = ROOT_PREFIX + 'assets/icons/icon.svg'; };
      media.appendChild(img);

      const body = document.createElement('div');
      body.className = 'faq-deal-body';
      const cond = document.createElement('span');
      cond.className = 'faq-deal-cond';
      cond.textContent = p.condition || 'Inspected';
      const title = document.createElement('span');
      title.className = 'faq-deal-title';
      title.textContent = p.title || 'Item';
      const foot = document.createElement('div');
      foot.className = 'faq-deal-foot';
      const price = document.createElement('span');
      price.className = 'faq-deal-price';
      price.textContent = '$' + Number(p.price || 0).toFixed(2);
      const cta = document.createElement('span');
      cta.className = 'faq-deal-cta';
      cta.textContent = 'View deal →';
      foot.append(price, cta);

      body.append(cond, title, foot);
      a.append(media, body);
      li.appendChild(a);
      grid.appendChild(li);
    });
    section.hidden = false;
  }

  async function init() {
    bindTriggers();
    resolveCrossPageHashLinks();
    if ($('copyright')) {
      $('copyright').textContent = '\u00A9 ' + new Date().getFullYear() + ' Asaeg-o Store. All rights reserved.';
    }

    let store = { name: 'Asaeg-o Store', support: { enabled: true } };
    let products = [];

    try {
      const c = await getClient();
      if (c) {
        const [settingsRes, prodRes] = await Promise.all([
          c.from('store_settings').select('settings').eq('id', 1).maybeSingle(),
          c.from('products').select('sku,title,price,quantity,condition,image_url').eq('published', true).limit(100)
        ]);
        if (settingsRes && !settingsRes.error && settingsRes.data && settingsRes.data.settings) {
          store = Object.assign(store, settingsRes.data.settings);
        }
        if (prodRes && !prodRes.error && Array.isArray(prodRes.data)) {
          products = prodRes.data.map((r) => ({
            id: r.sku,
            title: r.title,
            price: Number(r.price) || 0,
            quantity: Number(r.quantity) || 0,
            condition: r.condition || 'Used',
            image: r.image_url || ''
          }));
        }
      }
    } catch {
      /* keep static FAQ page fully functional offline or if Supabase is unreachable */
    }

    renderFooterContact(store);
    renderPopularDeals(products);
    if (window.AsaegSupport) {
      window.AsaegSupport.init(store.support || { enabled: true }, getClient, () => ({
        products,
        openProduct: (sku) => {
          location.href = ROOT_PREFIX + '?item=' + encodeURIComponent(sku);
        }
      }));
    }

    const inlineForm = $('inlineTrackForm');
    if (inlineForm) {
      const inp = $('inlineTrackOrderId');
      const btn = $('inlineTrackBtn');
      const out = $('inlineTrackResult');
      const runLookup = async () => {
        if (!out || !inp || !window.AsaegSupport || !window.AsaegSupport.lookupOrder) return;
        const orderId = (inp.value || '').trim().toUpperCase();
        if (btn) { btn.disabled = true; btn.textContent = '...'; }
        out.replaceChildren();
        const lead = document.createElement('p');
        lead.className = 'track-lead';
        lead.style.color = '#E2E8F0';
        lead.textContent = 'Checking order status...';
        out.appendChild(lead);
        const res = await window.AsaegSupport.lookupOrder(orderId);
        if (btn) { btn.disabled = false; btn.textContent = 'Track'; }
        out.replaceChildren();
        if (res.ok && window.AsaegSupport.renderTrackCard) {
          out.appendChild(window.AsaegSupport.renderTrackCard(res.order));
        } else {
          const err = document.createElement('p');
          err.className = 'track-err';
          err.style.background = 'rgba(254, 242, 242, 0.96)';
          err.style.padding = '10px 12px';
          err.style.borderRadius = '8px';
          err.textContent = res.error || 'Could not find that order number.';
          out.appendChild(err);
        }
      };
      inlineForm.addEventListener('submit', (e) => {
        e.preventDefault();
        runLookup();
      });
      const qsOrder = new URLSearchParams(location.search).get('order');
      if (qsOrder && inp) {
        inp.value = qsOrder.trim().toUpperCase();
        runLookup();
      }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
