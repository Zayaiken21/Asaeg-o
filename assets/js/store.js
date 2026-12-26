/* =====================================================================
   store.js — Asaeg-o Storefront Logic
   Connects live to Supabase for products, store settings, customer auth,
   multi-marketplace referral comparison (eBay, Amazon, Walmart), and
   guest-first Stripe / PayPal checkout.
   ===================================================================== */
(function () {
  'use strict';

  const CONFIG = window.ASAEG_CONFIG || {};
  const PAGE_SIZE = 24;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canTilt = window.matchMedia('(hover: hover) and (pointer: fine)').matches && !reduceMotion;

  const state = {
    store: {},
    products: [],
    selected: null,
    detailItem: null,
    condition: 'all',
    platform: 'all',
    authMode: 'signin'
  };

  let client = null;
  let current = [];
  let shown = 0;
  let searchTimer = null;

  const $ = (id) => document.getElementById(id);

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function safeUrl(raw) {
    const v = String(raw || '').trim();
    if (!v) return '';
    try {
      const u = new URL(v, location.origin);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
    } catch {
      return '';
    }
  }

  const money = (n) => new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: state.store.currency || 'USD'
  }).format(Number(n) || 0);

  const platformLabel = (p) => (p === 'Facebook' ? 'Facebook Marketplace' : p) || 'Direct';

  function stockInfo(qty) {
    if (!(qty > 0)) return { cls: 'out', text: 'Sold out', out: true };
    if (qty === 1) return { cls: 'low', text: 'Last one left', out: false };
    if (qty <= 3) return { cls: 'low', text: 'Only ' + qty + ' left', out: false };
    return { cls: 'in', text: 'In stock', out: false };
  }

  function uniqueValues(key) {
    return [...new Set(state.products.map((p) => p[key]).filter(Boolean))];
  }

  function isConfigured() {
    return Boolean(CONFIG.supabaseUrl) && !CONFIG.supabaseUrl.includes('YOUR-PROJECT');
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = make('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function getClient() {
    if (client) return client;
    if (!isConfigured()) return null;
    if (!window.supabase) await loadScript(CONFIG.supabaseCdn);
    client = window.AsaegSupabase || window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
    window.AsaegSupabase = client;
    return client;
  }

  function parseOptionalPrice(v) {
    const n = Number(v);
    return (v !== '' && v !== null && v !== undefined && Number.isFinite(n) && n >= 0) ? n : null;
  }

  function buildOffersForItem(row) {
    const map = (state.store.marketplaceOffers && typeof state.store.marketplaceOffers === 'object')
      ? state.store.marketplaceOffers
      : {};
    const extra = map[row.sku] || {};
    const offers = [];

    const ebayUrl = safeUrl(extra.ebayUrl || row.affiliate_url || (row.platform === 'eBay' ? row.source_url : ''));
    const ebayPrice = parseOptionalPrice(extra.ebayPrice);
    if (ebayUrl) offers.push({ key: 'ebay', label: 'eBay Store', url: ebayUrl, price: ebayPrice, note: 'eBay Money Back Guarantee' });

    const amazonUrl = safeUrl(extra.amazonUrl);
    const amazonPrice = parseOptionalPrice(extra.amazonPrice);
    if (amazonUrl) offers.push({ key: 'amazon', label: 'Amazon', url: amazonUrl, price: amazonPrice, note: 'Amazon A-to-z Guarantee' });

    const walmartUrl = safeUrl(extra.walmartUrl);
    const walmartPrice = parseOptionalPrice(extra.walmartPrice);
    if (walmartUrl) offers.push({ key: 'walmart', label: 'Walmart', url: walmartUrl, price: walmartPrice, note: 'Walmart Buyer Protection' });

    // Include original listing if it isn't already represented by eBay/Amazon/Walmart
    const sourceUrl = safeUrl(row.source_url);
    if (sourceUrl && !offers.some((o) => o.url === sourceUrl)) {
      offers.push({ key: 'source', label: 'Original listing (' + platformLabel(row.platform) + ')', url: sourceUrl, price: null, note: 'External verified listing' });
    }
    return offers;
  }

  function mapRow(row) {
    return {
      id: row.sku,
      title: row.title,
      price: Number(row.price),
      quantity: Number(row.quantity) || 0,
      condition: row.condition || '',
      platform: row.platform || 'Other',
      description: row.description || '',
      image: safeUrl(row.image_url),
      sourceUrl: safeUrl(row.source_url),
      affiliateUrl: safeUrl(row.affiliate_url),
      stripeLink: safeUrl(row.stripe_link),
      offers: buildOffersForItem(row)
    };
  }

  async function loadStore() {
    const c = await getClient();
    if (!c) return null;
    const [settings, products] = await Promise.all([
      c.from('store_settings').select('settings').eq('id', 1).maybeSingle(),
      c.from('products').select('*').eq('published', true).order('created_at', { ascending: false })
    ]);
    if (settings.error) throw settings.error;
    if (products.error) throw products.error;
    state.store = (settings.data && settings.data.settings) || {};
    return {
      store: state.store,
      products: products.data.map(mapRow)
    };
  }

  function makeProductImage(item, eager, className) {
    if (!item.image) return makeFallbackMedia(item.title);
    const img = make('img', className || '');
    img.src = item.image;
    img.alt = item.title + (item.condition ? ' – ' + item.condition : '');
    img.referrerPolicy = 'no-referrer';
    img.loading = eager ? 'eager' : 'lazy';
    if (eager) img.fetchPriority = 'high';
    img.decoding = 'async';
    img.addEventListener('error', () => {
      const parent = img.parentNode;
      if (parent) parent.replaceChild(makeFallbackMedia(item.title), img);
    }, { once: true });
    return img;
  }

  function makeFallbackMedia(title) {
    const box = make('div', 'media-fallback');
    box.setAttribute('aria-hidden', 'true');
    const initial = (title || 'A').trim().charAt(0).toUpperCase();
    box.append(document.createTextNode(initial), make('span', '', 'Photo updating'));
    return box;
  }

  /* Product Cards */
  function buildCard(item, eager) {
    const li = make('li');
    const card = make('article', 'card');
    const stock = stockInfo(item.quantity);

    const media = make('div', 'media');
    const hit = make('button', 'photo-hit');
    hit.type = 'button';
    hit.setAttribute('aria-label', 'Inspect details for ' + item.title);
    hit.appendChild(makeProductImage(item, eager));
    hit.addEventListener('click', () => openProductDetail(item));
    media.appendChild(hit);

    const body = make('div', 'body');
    const metaParts = [item.condition, platformLabel(item.platform), item.id].filter(Boolean);
    const meta = make('div', 'meta', metaParts.join(' · '));

    const titleBtn = make('button', 'title-btn');
    titleBtn.type = 'button';
    titleBtn.appendChild(make('h3', 'title', item.title));
    titleBtn.addEventListener('click', () => openProductDetail(item));

    const priceLine = make('div', 'price-line');
    priceLine.append(
      make('span', 'price', money(item.price)),
      make('span', 'stock ' + stock.cls, stock.text)
    );

    const actions = make('div', 'card-actions');
    const buyRow = make('div', 'buy-row');

    const buy = make('button', 'buy', stock.out ? 'Sold out' : 'Buy direct');
    buy.type = 'button';
    buy.disabled = stock.out;
    buy.setAttribute('aria-label', (stock.out ? 'Sold out: ' : 'Buy direct: ') + item.title);
    buy.addEventListener('click', () => openCheckout(item));

    const details = make('button', 'details-btn', 'Details');
    details.type = 'button';
    details.addEventListener('click', () => openProductDetail(item));

    buyRow.append(buy, details);
    actions.appendChild(buyRow);

    if (item.offers.length) {
      const inline = make('div', 'market-links-inline');
      item.offers.slice(0, 3).forEach((offer) => {
        const a = make('a', '', offer.price !== null ? offer.label + ' ' + money(offer.price) : offer.label + ' ↗');
        a.href = offer.url;
        a.target = '_blank';
        a.rel = offer.key === 'source' ? 'noopener noreferrer' : 'sponsored noopener noreferrer';
        a.addEventListener('click', () => {
          if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', offer.key + ' | ' + item.id);
        });
        inline.appendChild(a);
      });
      actions.appendChild(inline);
    }

    body.append(meta, titleBtn, priceLine, actions);
    card.append(media, body);
    li.appendChild(card);
    return li;
  }

  /* Product Detail & Multi-Marketplace Price Compare Modal */
  function openProductDetail(item) {
    state.detailItem = item;
    const stock = stockInfo(item.quantity);

    const media = $('pmMedia');
    media.replaceChildren(makeProductImage(item, true));

    $('pmMeta').textContent = [item.condition, platformLabel(item.platform), 'SKU ' + item.id].filter(Boolean).join(' · ');
    $('pmTitle').textContent = item.title;
    $('pmPrice').textContent = money(item.price);

    const stockEl = $('pmStock');
    stockEl.textContent = stock.text + (item.quantity > 0 ? ' (' + item.quantity + ' available)' : '');
    stockEl.className = 'pm-stock ' + stock.cls;

    $('pmDesc').textContent = item.description || 'Inspected, condition-graded, and ready to ship. Select direct checkout below or compare against our partner marketplace listings.';

    const buyBtn = $('pmBuyBtn');
    buyBtn.disabled = stock.out;
    buyBtn.textContent = stock.out ? 'Sold out' : 'Buy direct — ' + money(item.price);
    buyBtn.onclick = () => {
      $('productModal').close();
      openCheckout(item);
    };

    const compareBox = $('pmCompare');
    const compareList = $('pmCompareList');
    compareList.replaceChildren();

    if (item.offers.length) {
      const priced = item.offers.filter((o) => o.price !== null).map((o) => o.price);
      const lowest = Math.min(item.price, ...priced);
      item.offers.forEach((offer) => {
        const a = make('a', 'pm-offer');
        a.href = offer.url;
        a.target = '_blank';
        a.rel = offer.key === 'source' ? 'noopener noreferrer' : 'sponsored noopener noreferrer';
        a.addEventListener('click', () => {
          if (window.AsaegAnalytics) window.AsaegAnalytics.track('link', offer.key + ' modal | ' + item.id);
        });

        const left = make('div');
        left.append(make('div', 'pm-offer-name', offer.label));
        const subText = (offer.price !== null && offer.price <= lowest && priced.length > 0)
          ? 'Lowest listed price · ' + offer.note
          : offer.note;
        left.append(make('div', 'pm-offer-sub', subText));

        const right = make('div', 'pm-offer-price', offer.price !== null ? money(offer.price) + ' ↗' : 'View offer ↗');
        a.append(left, right);
        compareList.appendChild(a);
      });
      compareBox.hidden = false;
    } else {
      compareBox.hidden = true;
    }

    $('productModal').showModal();
  }

  function setupProductModal() {
    const dlg = $('productModal');
    if (!dlg) return;
    $('pmClose').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  }

  /* Filters, Search, Sorting & Paging */
  function buildFilters() {
    const conditionBox = $('conditionFilter');
    const platformBox = $('platformFilter');
    conditionBox.replaceChildren();
    platformBox.replaceChildren();

    const chip = (label, value, group) => {
      const b = make('button', 'chip-btn', label);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(state[group] === value));
      b.addEventListener('click', () => {
        state[group] = value;
        buildFilters();
        render();
      });
      return b;
    };

    conditionBox.appendChild(chip('All', 'all', 'condition'));
    uniqueValues('condition').forEach((c) => conditionBox.appendChild(chip(c, c, 'condition')));
    platformBox.appendChild(chip('All', 'all', 'platform'));
    uniqueValues('platform').forEach((p) => platformBox.appendChild(chip(platformLabel(p), p, 'platform')));
  }

  function visibleProducts() {
    const q = $('q').value.trim().toLowerCase();
    let items = state.products.filter((p) =>
      (state.condition === 'all' || p.condition === state.condition) &&
      (state.platform === 'all' || p.platform === state.platform) &&
      (!q || [p.title, p.description, p.id, p.condition, p.platform].join(' ').toLowerCase().includes(q))
    );

    const sort = $('sort').value;
    if (sort === 'price-asc') items = [...items].sort((a, b) => a.price - b.price);
    if (sort === 'price-desc') items = [...items].sort((a, b) => b.price - a.price);
    if (sort === 'title') items = [...items].sort((a, b) => a.title.localeCompare(b.title));

    return [...items].sort((a, b) => ((a.quantity > 0) === (b.quantity > 0) ? 0 : a.quantity > 0 ? -1 : 1));
  }

  function updateCount() {
    const total = current.length;
    $('count').textContent = total === 0
      ? '0 items found'
      : 'Showing ' + shown + ' of ' + total + (total === 1 ? ' item' : ' items');
    $('more').hidden = shown >= total;
  }

  function appendBatch() {
    const grid = $('grid');
    const end = Math.min(shown + PAGE_SIZE, current.length);
    for (let i = shown; i < end; i++) {
      grid.appendChild(buildCard(current[i], i < 3));
    }
    shown = end;
    updateCount();
  }

  function render() {
    current = visibleProducts();
    shown = 0;
    const grid = $('grid');
    grid.replaceChildren();
    if (!current.length) {
      grid.appendChild(make('li', 'empty', 'No items match your current search or filter. Try clearing the search box.'));
      updateCount();
      return;
    }
    appendBatch();
  }

  function setupSearchAndSort() {
    $('q').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(render, 140);
    });
    $('sort').addEventListener('input', render);
  }

  function setupLoadMore() {
    $('more').addEventListener('click', appendBatch);
  }

  /* Featured Rail & Hero Showcase */
  function featuredItems() {
    const ids = Array.isArray(state.store.featured) ? state.store.featured : [];
    const picked = ids.length
      ? ids.map((id) => state.products.find((p) => p.id === id)).filter(Boolean)
      : state.products.filter((p) => p.quantity > 0);
    return picked.slice(0, 8);
  }

  function renderRail() {
    const section = $('featured');
    const rail = $('rail');
    rail.replaceChildren();
    const items = featuredItems();
    // Avoid duplicating a lone item directly above the identical catalog grid
    if (items.length < 2) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    items.forEach((item, idx) => rail.appendChild(buildCard(item, idx < 2)));
  }

  function setupRailArrows() {
    const rail = $('rail');
    const step = () => Math.min(rail.clientWidth * 0.85, 340);
    $('railPrev').addEventListener('click', () => rail.scrollBy({ left: -step(), behavior: 'smooth' }));
    $('railNext').addEventListener('click', () => rail.scrollBy({ left: step(), behavior: 'smooth' }));
  }

  function renderStage() {
    const stage = $('stage');
    const inner = $('stageInner');
    inner.replaceChildren();
    const items = featuredItems().slice(0, 3);
    if (!items.length) {
      stage.hidden = true;
      return;
    }
    stage.hidden = false;
    inner.className = 'stage-inner ' + (items.length === 1 ? 'single-item' : 'multi');

    items.forEach((item, i) => {
      const stock = stockInfo(item.quantity);
      const slab = make('div', 'slab s' + i);

      const media = make('div', 'slab-media');
      const imgBtn = make('button', 'photo-hit');
      imgBtn.type = 'button';
      imgBtn.setAttribute('aria-label', 'Inspect ' + item.title);
      imgBtn.appendChild(makeProductImage(item, i === 0));
      imgBtn.addEventListener('click', () => openProductDetail(item));
      media.appendChild(imgBtn);

      const kicker = make('div', 'slab-kicker', [item.condition, platformLabel(item.platform), stock.text].filter(Boolean).join(' · '));
      const name = make('div', 'slab-name', item.title);

      const row = make('div', 'slab-row');
      const buy = make('button', 'btn btn-primary slab-buy', stock.out ? 'Sold out' : 'Buy direct');
      buy.type = 'button';
      buy.disabled = stock.out;
      buy.addEventListener('click', () => openCheckout(item));
      row.append(make('span', 'price', money(item.price)), buy);

      slab.append(media, kicker, name, row);
      inner.appendChild(slab);
    });
  }

  function setupStageParallax() {
    if (!canTilt) return;
    const hero = $('top');
    const inner = $('stageInner');
    hero.addEventListener('pointermove', (e) => {
      const r = hero.getBoundingClientRect();
      inner.style.setProperty('--px', ((e.clientX - r.left) / r.width - 0.5).toFixed(3));
      inner.style.setProperty('--py', ((e.clientY - r.top) / r.height - 0.5).toFixed(3));
    });
    hero.addEventListener('pointerleave', () => {
      inner.style.setProperty('--px', '0');
      inner.style.setProperty('--py', '0');
    });
  }

  /* Guest-First Checkout */
  function paypalUrl(item) {
    const params = new URLSearchParams({
      cmd: '_xclick',
      business: state.store.paypalBusiness,
      item_name: item.title,
      item_number: item.id,
      amount: Number(item.price).toFixed(2),
      currency_code: state.store.currency || 'USD'
    });
    return 'https://www.paypal.com/cgi-bin/webscr?' + params.toString();
  }

  function updateNext() {
    const choice = document.querySelector('input[name="pay"]:checked');
    const note = $('nextNote');
    note.replaceChildren();
    if (!choice) {
      note.textContent = 'Direct online payment links are being finalized for this item. Use the partner store links on the item details or reach out via Help.';
      return;
    }
    const text = choice.value === 'stripe'
      ? "You will complete card payment on Stripe's encrypted checkout page."
      : "You will log in or check out as a guest on PayPal's encrypted page.";
    note.append(make('strong', '', 'Next step: '), text);
  }

  function openCheckout(item) {
    if (window.AsaegAnalytics) window.AsaegAnalytics.track('buy', item.id);
    state.selected = item;
    const stock = stockInfo(item.quantity);

    const thumb = $('sumThumb');
    thumb.replaceChildren(makeProductImage(item, true));

    $('sumName').textContent = item.title;
    $('sumMeta').textContent = [item.condition, platformLabel(item.platform)].filter(Boolean).join(' · ');
    $('sumPrice').textContent = money(item.price);
    $('sumTotal').textContent = money(item.price);
    $('sumStock').textContent = stock.text;
    $('sumItemId').textContent = 'SKU ' + item.id;
    $('sumShip').textContent = state.store.shippingPolicy ? 'See policy in FAQ' : 'Confirmed at checkout';

    const options = [
      {
        value: 'stripe',
        title: 'Card via Stripe',
        desc: 'Visa, Mastercard, American Express, Apple Pay & Google Pay.',
        ok: Boolean(item.stripeLink),
        off: 'Stripe link not configured for this item yet'
      },
      {
        value: 'paypal',
        title: 'PayPal',
        desc: 'PayPal balance, linked bank, or debit/credit card as guest.',
        ok: Boolean(state.store.paypalBusiness),
        off: 'PayPal checkout is not configured yet'
      }
    ];
    const first = options.find((o) => o.ok);

    const box = $('opts');
    box.replaceChildren();
    options.forEach((o) => {
      const label = make('label', 'method' + (o.ok ? '' : ' off'));
      const input = make('input');
      input.type = 'radio';
      input.name = 'pay';
      input.value = o.value;
      input.disabled = !o.ok;
      input.checked = Boolean(first && first.value === o.value);
      input.addEventListener('change', updateNext);
      label.append(input, make('span', 'mt', o.title), make('span', 'md', o.ok ? o.desc : o.off));
      box.appendChild(label);
    });

    $('continue').disabled = !first;
    updateNext();
    $('checkout').showModal();
  }

  function setupCheckout() {
    $('continue').addEventListener('click', () => {
      const choice = document.querySelector('input[name="pay"]:checked');
      if (!choice || !state.selected) return;
      if (window.AsaegAnalytics) window.AsaegAnalytics.track('checkout', choice.value + ' | ' + state.selected.id);
      window.location.href = choice.value === 'stripe'
        ? state.selected.stripeLink
        : paypalUrl(state.selected);
    });
    $('cancel').addEventListener('click', () => $('checkout').close());
    $('closeBtn').addEventListener('click', () => $('checkout').close());
    $('checkout').addEventListener('click', (e) => { if (e.target === $('checkout')) $('checkout').close(); });
  }

  /* Customer Accounts */
  function showAuthMode(mode) {
    state.authMode = mode;
    const create = mode === 'create';
    $('accountTitle').textContent = create ? 'Create your account' : 'Sign in to your account';
    $('authLead').textContent = create
      ? 'Use your email and a password of at least 8 characters.'
      : 'Optional—sign in to manage your details or access store tools.';
    $('authSubmit').textContent = create ? 'Create account' : 'Sign in';
    $('authPassword').autocomplete = create ? 'new-password' : 'current-password';
    $('authToggle').textContent = create ? 'Already have an account? Sign in' : 'New here? Create an account';
    $('authMsg').textContent = '';
    $('authMsg').classList.remove('err');
  }

  async function openAccount() {
    const c = await getClient().catch(() => null);
    if (!c) {
      $('acctBtn').textContent = 'Unavailable';
      return;
    }
    const { data } = await c.auth.getSession();
    const signedIn = data.session && data.session.user;
    $('signedOut').hidden = Boolean(signedIn);
    $('signedIn').hidden = !signedIn;
    if (signedIn) $('whoEmail').textContent = 'Signed in as ' + signedIn.email;
    else showAuthMode('signin');
    $('account').showModal();
  }

  async function watchSession() {
    const c = await getClient().catch(() => null);
    if (!c) return;
    const { data } = await c.auth.getSession();
    if (data.session) $('acctBtn').textContent = 'My account';
    c.auth.onAuthStateChange((_event, session) => {
      $('acctBtn').textContent = session ? 'My account' : 'Sign in';
    });
  }

  async function submitAuth(e) {
    e.preventDefault();
    const c = await getClient();
    if (!c) return;

    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    const msg = $('authMsg');
    const creating = state.authMode === 'create';

    msg.classList.remove('err');
    msg.textContent = creating ? 'Creating your account...' : 'Signing in...';
    $('authSubmit').disabled = true;

    try {
      if (creating) {
        const { data, error } = await c.auth.signUp({ email, password, options: { emailRedirectTo: location.href } });
        if (error) throw error;
        msg.textContent = data.session
          ? 'Your account is ready.'
          : 'Check your email to confirm your account, then sign in.';
        if (data.session) setTimeout(() => $('account').close(), 900);
      } else {
        const { error } = await c.auth.signInWithPassword({ email, password });
        if (error) throw error;
        $('account').close();
      }
    } catch (err) {
      msg.classList.add('err');
      msg.textContent = (err && err.message) ? err.message : 'Something went wrong. Please try again.';
    } finally {
      $('authPassword').value = '';
      $('authSubmit').disabled = false;
    }
  }

  async function signOut() {
    const c = await getClient();
    if (c) await c.auth.signOut();
    $('account').close();
  }

  function setupAccountControls() {
    $('acctBtn').addEventListener('click', openAccount);
    $('authToggle').addEventListener('click', () => showAuthMode(state.authMode === 'create' ? 'signin' : 'create'));
    $('authClose').addEventListener('click', () => $('account').close());
    $('acctCloseIcon').addEventListener('click', () => $('account').close());
    $('signedInClose').addEventListener('click', () => $('account').close());
    $('authForm').addEventListener('submit', submitAuth);
    $('signOut').addEventListener('click', signOut);
    $('account').addEventListener('click', (e) => { if (e.target === $('account')) $('account').close(); });
  }

  /* Marketplace Partner Links, Store Text, FAQ & Dynamic SEO */
  function applyMarketplaceLinks() {
    const links = state.store.storeLinks || {};
    const bind = (id, rawUrl, label) => {
      const el = $(id);
      if (!el) return;
      const url = safeUrl(rawUrl);
      if (url) {
        el.href = url;
        el.target = '_blank';
        el.rel = 'sponsored noopener noreferrer';
        el.textContent = label + ' ↗';
      } else {
        el.href = '#shop';
        el.removeAttribute('target');
        el.removeAttribute('rel');
        el.textContent = 'View catalog';
      }
    };
    bind('mpEbay', links.ebay, 'Visit eBay store');
    bind('mpAmazon', links.amazon, 'Visit Amazon');
    bind('mpWalmart', links.walmart, 'Visit Walmart');

    if (links.disclosure && $('affiliateNote')) {
      $('affiliateNote').textContent = links.disclosure;
    }
  }

  function buildFaqItems() {
    const s = state.store;
    return [
      ['How do direct checkout and partner store links work?',
        'Items available directly on Asaeg-o can be purchased via encrypted Stripe or PayPal checkout. When an item is also listed on our eBay, Amazon, or Walmart storefronts, we link it side-by-side so you can choose your preferred shipping perks, gift cards, or buyer protection.'],
      ['Is my payment information safe?',
        'Yes. All direct card and PayPal details are entered exclusively on Stripe or PayPal’s encrypted checkout pages—never processed or stored on our servers.'],
      ['Do you earn a commission on eBay, Amazon, or Walmart links?',
        'Yes. When you click through to our partner marketplace listings and complete a qualifying purchase, Asaeg-o may earn a small referral commission at zero additional cost to you.'],
      ['What is your shipping policy?',
        s.shippingPolicy || 'Orders ship promptly with tracking. Marketplace purchases follow the shipping speeds and guarantees of eBay, Amazon, or Walmart.'],
      ['What is your return policy?',
        s.returnPolicy || 'Please reach out via our Help widget or contact email if you have any issue with an order. Partner marketplace purchases are also covered by each platform’s buyer protection policy.']
    ];
  }

  function renderFaq() {
    const list = $('faqList');
    list.replaceChildren();
    buildFaqItems().forEach(([question, answer]) => {
      const d = make('details');
      d.append(make('summary', '', question), make('p', '', answer));
      list.appendChild(d);
    });
  }

  function renderStoreText() {
    const s = state.store;
    const setText = (id, value) => { if (value && $(id)) $(id).textContent = value; };
    setText('heroEyebrow', s.heroEyebrow);
    setText('heroTitle', s.heroTitle);
    setText('heroLead', s.heroLead);
    setText('storyBody1', s.storyBody1);
    setText('footName', s.name);

    const storeName = s.name || 'Asaeg-o Store';
    $('copyright').textContent = '\u00A9 ' + new Date().getFullYear() + ' ' + storeName + '. All rights reserved.';

    const contact = $('footContact');
    contact.replaceChildren();
    if (s.contactEmail) {
      const a = make('a', '', s.contactEmail);
      a.href = 'mailto:' + s.contactEmail;
      contact.appendChild(a);
    }
    const formatPhone = (raw) => {
      const digits = raw.replace(/\D/g, '');
      if (digits.length === 10) return '(' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6);
      if (digits.length === 11 && digits[0] === '1') {
        return '+1 (' + digits.slice(1, 4) + ') ' + digits.slice(4, 7) + '-' + digits.slice(7);
      }
      return raw;
    };
    const phone = s.support && s.support.phone ? String(s.support.phone).trim() : '';
    if (phone) {
      const a = make('a', 'mono-num', formatPhone(phone));
      a.href = 'tel:' + phone.replace(/[^\d+]/g, '');
      contact.appendChild(a);
    }

    const title = storeName + ' – Verified Deals on Direct, eBay & Amazon';
    document.title = title;
    const desc = s.description || 'Shop inspected new and pre-owned items with clear grading and live stock. Buy direct via Stripe or PayPal, or compare our eBay, Amazon, and Walmart prices.';
    const setMeta = (selector, value) => {
      const el = document.querySelector(selector);
      if (el && value) el.setAttribute('content', value);
    };
    setMeta('meta[name="description"]', desc);
    setMeta('meta[property="og:title"]', title);
    setMeta('meta[property="og:description"]', desc);
    setMeta('meta[name="twitter:title"]', title);
    setMeta('meta[name="twitter:description"]', desc);

    const canonicalUrl = safeUrl(s.siteUrl) || (location.origin + location.pathname);
    if ($('canonicalLink')) $('canonicalLink').href = canonicalUrl;
    if ($('ogUrl')) $('ogUrl').setAttribute('content', canonicalUrl);
  }

  function injectJsonLd() {
    const s = state.store;
    const name = s.name || 'Asaeg-o Store';
    const siteUrl = safeUrl(s.siteUrl) || (location.origin + location.pathname);
    const faqEntities = buildFaqItems().map(([q, a]) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a }
    }));

    const data = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Organization',
          name,
          url: siteUrl,
          description: s.description || undefined,
          email: s.contactEmail || undefined
        },
        {
          '@type': 'WebSite',
          name,
          url: siteUrl,
          potentialAction: {
            '@type': 'SearchAction',
            target: siteUrl + '#shop?q={search_term_string}',
            'query-input': 'required name=search_term_string'
          }
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: siteUrl },
            { '@type': 'ListItem', position: 2, name: 'Shop', item: siteUrl + '#shop' }
          ]
        },
        {
          '@type': 'FAQPage',
          mainEntity: faqEntities
        },
        {
          '@type': 'ItemList',
          name: name + ' catalog',
          numberOfItems: state.products.length,
          itemListElement: state.products.map((p, i) => {
            const prices = [p.price, ...p.offers.filter((o) => o.price !== null).map((o) => o.price)];
            const lowPrice = Math.min(...prices);
            const highPrice = Math.max(...prices);
            return {
              '@type': 'ListItem',
              position: i + 1,
              item: {
                '@type': 'Product',
                name: p.title,
                description: p.description || undefined,
                sku: p.id,
                image: p.image || undefined,
                offers: {
                  '@type': prices.length > 1 ? 'AggregateOffer' : 'Offer',
                  lowPrice: lowPrice.toFixed(2),
                  highPrice: highPrice.toFixed(2),
                  price: Number(p.price).toFixed(2),
                  offerCount: prices.length,
                  priceCurrency: s.currency || 'USD',
                  availability: p.quantity > 0 ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
                  itemCondition: p.condition === 'New' ? 'https://schema.org/NewCondition' : 'https://schema.org/UsedCondition',
                  url: siteUrl + '#shop'
                }
              }
            };
          })
        }
      ]
    };

    const existing = $('baseJsonLd');
    if (existing) existing.textContent = JSON.stringify(data);
    else {
      const el = make('script');
      el.type = 'application/ld+json';
      el.id = 'baseJsonLd';
      el.textContent = JSON.stringify(data);
      document.head.appendChild(el);
    }
  }

  function showMessage(text) {
    const grid = $('grid');
    grid.replaceChildren(make('li', 'empty', text));
    $('count').textContent = '';
  }

  async function init() {
    setupProductModal();
    setupCheckout();
    setupAccountControls();
    setupSearchAndSort();
    setupRailArrows();
    setupLoadMore();

    try {
      const loaded = await loadStore();
      if (!loaded) {
        showMessage('Store configuration is pending. Please check back soon.');
        renderFaq();
        return;
      }

      state.store = loaded.store;
      state.products = loaded.products;

      renderStoreText();
      applyMarketplaceLinks();
      buildFilters();
      renderFaq();
      renderRail();
      renderStage();
      setupStageParallax();
      injectJsonLd();
      render();
      watchSession();

      if (window.AsaegSupport) window.AsaegSupport.init(state.store.support, getClient);
    } catch {
      showMessage('Live inventory could not be loaded right now. Please refresh the page.');
      renderFaq();
    }
  }

  init();
})();
