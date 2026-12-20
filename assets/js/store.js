/* =====================================================================
   store.js
   The Asaeg-o storefront. All data comes from Supabase.

   Structure
     1. Configuration and state
     2. Helpers
     3. Connection and data
     4. Product cards
     5. Filters, search, sorting and paging
     6. Featured rail and 3D showcase
     7. Depth and motion
     8. Checkout
     9. Customer accounts
    10. Page text, search-engine data and questions
    11. Start-up
   ===================================================================== */
(function () {
  'use strict';

  /* 1. Configuration and state */
  const CONFIG = window.ASAEG_CONFIG || {};
  const PAGE_SIZE = 24;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canTilt = window.matchMedia('(hover: hover) and (pointer: fine)').matches && !reduceMotion;

  const state = {
    store: {},            // settings row from Supabase (store_settings)
    products: [],         // published items
    selected: null,       // item open in checkout
    condition: 'all',     // active condition filter
    platform: 'all',      // active listing-source filter
    authMode: 'signin'    // 'signin' or 'create'
  };

  let client = null;      // Supabase client, created once
  let current = [];       // items that match the filters
  let shown = 0;          // how many of `current` are drawn
  let searchTimer = null;

  const $ = (id) => document.getElementById(id);

  /* 2. Helpers */
  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  const money = (n) => new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: state.store.currency || 'USD'
  }).format(Number(n) || 0);

  const platformLabel = (p) => (p === 'Facebook' ? 'Facebook Marketplace' : p) || 'Other';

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

  /* 3. Connection and data */
  async function getClient() {
    if (client) return client;
    if (!isConfigured()) return null;
    if (!window.supabase) await loadScript(CONFIG.supabaseCdn);
    // One shared client per page, so every script sees the same sign-in.
    client = window.AsaegSupabase || window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
    window.AsaegSupabase = client;
    return client;
  }

  function mapRow(row) {
    return {
      id: row.sku,
      title: row.title,
      price: Number(row.price),
      quantity: row.quantity,
      condition: row.condition,
      platform: row.platform,
      description: row.description,
      image: row.image_url,
      sourceUrl: row.source_url,
      affiliateUrl: row.affiliate_url,
      stripeLink: row.stripe_link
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
    return {
      store: (settings.data && settings.data.settings) || {},
      products: products.data.map(mapRow)
    };
  }

  /* 4. Product cards */
  function buildMedia(item, first) {
    const media = make('div', 'media');
    if (item.image) {
      const img = make('img');
      img.src = item.image;
      img.alt = item.title;
      // The first few photos are what visitors see first: load them now, with high priority.
      img.loading = first ? 'eager' : 'lazy';
      if (first) img.fetchPriority = 'high';
      img.decoding = 'async';
      img.width = 400;
      img.height = 300;
      // Click the photo: open the real listing if there is one, otherwise show it full size.
      const hit = make('button', 'photo-hit');
      hit.type = 'button';
      hit.setAttribute('aria-label', (item.sourceUrl ? 'Open listing: ' : 'View full photo: ') + item.title);
      hit.appendChild(img);
      hit.addEventListener('click', () => item.sourceUrl ? window.open(item.sourceUrl, '_blank', 'noopener') : openPhoto(item));
      media.appendChild(hit);
    } else {
      media.textContent = (item.title || '?').charAt(0).toUpperCase();
      media.setAttribute('aria-hidden', 'true');
    }
    if (item.condition === 'New') media.appendChild(make('span', 'tag', 'New'));
    return media;
  }

  function buildBody(item) {
    const stock = stockInfo(item.quantity);
    const body = make('div', 'body');
    body.append(
      make('div', 'meta', [item.condition, platformLabel(item.platform)].filter(Boolean).join(' | ')),
      make('h3', 'title', item.title),
      make('div', 'price', money(item.price)),
      make('div', 'stock ' + stock.cls, stock.text)
    );
    return body;
  }

  function buildActions(item) {
    const stock = stockInfo(item.quantity);
    const actions = make('div', 'card-actions');

    const buy = make('button', 'buy', stock.out ? 'Sold out' : 'Buy now');
    buy.type = 'button';
    buy.disabled = stock.out;
    buy.setAttribute('aria-label', (stock.out ? 'Sold out: ' : 'Buy now: ') + item.title);
    buy.addEventListener('click', () => openCheckout(item));
    actions.appendChild(buy);

    if (item.sourceUrl) {
      const link = make('a', 'view', 'View original listing');
      link.href = item.sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      actions.appendChild(link);
    }
    if (item.affiliateUrl) {
      const ebay = make('a', 'view ebay', 'Buy on eBay');
      ebay.href = item.affiliateUrl;
      ebay.target = '_blank';
      ebay.rel = 'sponsored noopener noreferrer';
      ebay.setAttribute('aria-label', 'Buy on eBay: ' + item.title);
      actions.appendChild(ebay);
    }
    return actions;
  }

  /* Full-size photo viewer (used when an item has no listing link) */
  function openPhoto(item) {
    const dlg = $('photoBox') || (function () {
      const d = make('dialog', 'photo-box');
      d.id = 'photoBox';
      const close = make('button', 'photo-close', 'Close');
      close.type = 'button';
      close.addEventListener('click', () => d.close());
      d.append(close, make('img'));
      d.addEventListener('click', e => { if (e.target === d) d.close(); });
      document.body.appendChild(d);
      return d;
    })();
    const img = dlg.querySelector('img');
    img.src = item.image;
    img.alt = item.title;
    dlg.showModal();
  }

  function buildCard(item, first) {
    const li = make('li');
    const card = make('article', 'card');
    const glare = make('span', 'glare');
    glare.setAttribute('aria-hidden', 'true');

    const body = buildBody(item);
    body.appendChild(buildActions(item));

    card.append(glare, buildMedia(item, first), body);
    attachTilt(card);
    li.appendChild(card);
    return li;
  }

  /* 5. Filters, search, sorting and paging */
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

    conditionBox.appendChild(chip('All conditions', 'all', 'condition'));
    uniqueValues('condition').forEach((c) => conditionBox.appendChild(chip(c, c, 'condition')));
    platformBox.appendChild(chip('All sources', 'all', 'platform'));
    uniqueValues('platform').forEach((p) => platformBox.appendChild(chip(platformLabel(p), p, 'platform')));
  }

  function visibleProducts() {
    const q = $('q').value.trim().toLowerCase();
    let items = state.products.filter((p) =>
      (state.condition === 'all' || p.condition === state.condition) &&
      (state.platform === 'all' || p.platform === state.platform) &&
      (!q || [p.title, p.description, p.id, p.condition].join(' ').toLowerCase().includes(q))
    );

    const sort = $('sort').value;
    if (sort === 'price-asc') items = [...items].sort((a, b) => a.price - b.price);
    if (sort === 'price-desc') items = [...items].sort((a, b) => b.price - a.price);
    if (sort === 'title') items = [...items].sort((a, b) => a.title.localeCompare(b.title));

    // In-stock items first, sold-out items last.
    return [...items].sort((a, b) => ((a.quantity > 0) === (b.quantity > 0) ? 0 : a.quantity > 0 ? -1 : 1));
  }

  function updateCount() {
    const total = current.length;
    $('count').textContent = total === 0
      ? 'No items to show'
      : 'Showing ' + shown + ' of ' + total + (total === 1 ? ' item' : ' items');
    $('more').hidden = shown >= total;
  }

  function appendBatch() {
    const grid = $('grid');
    const end = Math.min(shown + PAGE_SIZE, current.length);
    for (let i = shown; i < end; i++) {
      // The first four cards in the grid are the ones visitors see first.
      const li = buildCard(current[i], i < 4);
      li.classList.add('reveal');
      li.style.transitionDelay = Math.min((i - shown) * 40, 320) + 'ms';
      grid.appendChild(li);
      revealSoon(li);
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
      grid.appendChild(make('li', 'empty', 'No items match these filters.'));
      updateCount();
      return;
    }
    appendBatch();
  }

  function setupSearchAndSort() {
    $('q').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(render, 150);
    });
    $('sort').addEventListener('input', render);
  }

  function setupLoadMore() {
    $('more').addEventListener('click', appendBatch);
    if (!('IntersectionObserver' in window)) return;
    const sentinel = make('div');
    sentinel.setAttribute('aria-hidden', 'true');
    $('more').after(sentinel);
    new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && shown < current.length) appendBatch();
    }, { rootMargin: '400px 0px' }).observe(sentinel);
  }

  /* 6. Featured rail and 3D showcase */
  function featuredItems() {
    const ids = Array.isArray(state.store.featured) ? state.store.featured : [];
    const picked = ids.length
      ? ids.map((id) => state.products.find((p) => p.id === id)).filter(Boolean)
      : state.products.filter((p) => p.quantity > 0);
    return picked.slice(0, 8);
  }

  function renderRail() {
    const rail = $('rail');
    rail.replaceChildren();
    const items = featuredItems();
    if (!items.length) {
      rail.appendChild(make('li', 'empty', 'Featured items will appear here.'));
      return;
    }
    items.forEach((item) => rail.appendChild(buildCard(item)));
  }

  function setupRailArrows() {
    const rail = $('rail');
    const step = () => Math.min(rail.clientWidth * 0.8, 340);
    $('railPrev').addEventListener('click', () => rail.scrollBy({ left: -step(), behavior: 'smooth' }));
    $('railNext').addEventListener('click', () => rail.scrollBy({ left: step(), behavior: 'smooth' }));
  }

  // Up to three featured items float in the hero, each with a Buy button.
  function renderStage() {
    const stage = $('stage');
    const inner = $('stageInner');
    inner.replaceChildren();
    const items = featuredItems().slice(0, 3);
    stage.hidden = items.length === 0;

    items.forEach((item, i) => {
      const stock = stockInfo(item.quantity);
      const slab = make('div', 'slab s' + i);

      const media = make('div', 'slab-media');
      if (item.image) {
        const img = make('img');
        img.src = item.image;
        img.alt = item.title;
        img.decoding = 'async';
        media.appendChild(img);
      } else {
        media.textContent = (item.title || '?').charAt(0).toUpperCase();
        media.setAttribute('aria-hidden', 'true');
      }

      const row = make('div', 'slab-row');
      const buy = make('button', 'buy slab-buy', stock.out ? 'Sold out' : 'Buy now');
      buy.type = 'button';
      buy.disabled = stock.out;
      buy.setAttribute('aria-label', (stock.out ? 'Sold out: ' : 'Buy now: ') + item.title);
      buy.addEventListener('click', () => openCheckout(item));
      row.append(make('span', 'price', money(item.price)), buy);

      slab.append(media, make('div', 'slab-name', item.title), make('div', 'stock ' + stock.cls, stock.text), row);
      inner.appendChild(slab);
    });
  }

  /* 7. Depth and motion */
  const revealObserver = ('IntersectionObserver' in window && !reduceMotion)
    ? new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('in');
            revealObserver.unobserve(e.target);
          }
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 })
    : null;

  function revealSoon(el) {
    if (!revealObserver) {
      el.classList.add('in');
      return;
    }
    revealObserver.observe(el);
  }

  // Tilts an element toward the pointer (mouse users only).
  function attachTilt(el) {
    if (!canTilt) return;
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      el.style.setProperty('--ry', ((x - 0.5) * 14).toFixed(2) + 'deg');
      el.style.setProperty('--rx', ((0.5 - y) * 12).toFixed(2) + 'deg');
      el.style.setProperty('--gx', (x * 100).toFixed(1) + '%');
      el.style.setProperty('--gy', (y * 100).toFixed(1) + '%');
    });
    el.addEventListener('pointerleave', () => {
      el.style.setProperty('--rx', '0deg');
      el.style.setProperty('--ry', '0deg');
    });
  }

  // The hero showcase follows the pointer across the hero.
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

  // Panels tilt, and sections rise into place as they scroll into view.
  function setupDepth() {
    if (reduceMotion) return;
    if (canTilt) {
      document.querySelectorAll('.story-card, .steps li').forEach((el) => {
        el.classList.add('tilt');
        attachTilt(el);
      });
    }
    if (!('IntersectionObserver' in window)) return;
    const sectionObserver = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          sectionObserver.unobserve(e.target);
        }
      });
    }, { rootMargin: '0px 0px -10% 0px', threshold: 0.08 });
    document.querySelectorAll('.story, [aria-labelledby="featured-title"], #shop, #how, #faq').forEach((el) => {
      el.classList.add('sec-in');
      sectionObserver.observe(el);
    });
  }

  /* 8. Checkout */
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
    if (!choice) return;
    const text = choice.value === 'stripe'
      ? "You will enter your card on Stripe's secure page, then return here."
      : "You will log in to PayPal or pay as a guest on PayPal's secure page.";
    note.append(make('strong', null, 'Next: '), text);
  }

  function openCheckout(item) {
    if (window.AsaegAnalytics) window.AsaegAnalytics.track('buy', item.id);
    state.selected = item;
    const stock = stockInfo(item.quantity);

    const thumb = $('sumThumb');
    thumb.replaceChildren();
    if (item.image) {
      const img = make('img');
      img.src = item.image;
      img.alt = '';
      thumb.appendChild(img);
    } else {
      thumb.textContent = (item.title || '?').charAt(0).toUpperCase();
    }

    $('sumName').textContent = item.title;
    $('sumMeta').textContent = [item.condition, platformLabel(item.platform)].filter(Boolean).join(' | ');
    $('sumPrice').textContent = money(item.price);
    $('sumTotal').textContent = money(item.price);
    $('sumStock').textContent = stock.text;
    $('sumItemId').textContent = 'Item ID: ' + item.id;
    $('sumShip').textContent = state.store.shippingPolicy ? 'See shipping policy' : 'Confirmed by provider';

    const options = [
      {
        value: 'stripe', title: 'Card via Stripe',
        desc: 'Visa, Mastercard, American Express and other cards supported by Stripe.',
        ok: Boolean(item.stripeLink), off: 'Not set up for this item yet'
      },
      {
        value: 'paypal', title: 'PayPal',
        desc: 'Pay from your PayPal balance or a linked card or bank account.',
        ok: Boolean(state.store.paypalBusiness), off: 'PayPal is not set up yet'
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
  }

  /* 9. Customer accounts */
  function showAuthMode(mode) {
    state.authMode = mode;
    const create = mode === 'create';
    $('accountTitle').textContent = create ? 'Create your account' : 'Sign in to your account';
    $('authLead').textContent = create
      ? 'Use an email and a password of at least 8 characters.'
      : 'Sign in to keep track of your details.';
    $('authSubmit').textContent = create ? 'Create account' : 'Sign in';
    $('authPassword').autocomplete = create ? 'new-password' : 'current-password';
    $('authToggle').textContent = create ? 'Already have an account? Sign in' : 'New here? Create an account';
    $('authMsg').textContent = '';
    $('authMsg').classList.remove('err');
  }

  async function openAccount() {
    const c = await getClient().catch(() => null);
    if (!c) {
      $('acctBtn').textContent = 'Setup needed';
      return;
    }
    const { data } = await c.auth.getSession();
    const signedIn = data.session && data.session.user;
    $('signedOut').hidden = Boolean(signedIn);
    $('signedIn').hidden = !signedIn;
    if (signedIn) {
      $('whoEmail').textContent = 'Signed in as ' + signedIn.email;
    } else {
      showAuthMode('signin');
    }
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
    $('signedInClose').addEventListener('click', () => $('account').close());
    $('authForm').addEventListener('submit', submitAuth);
    $('signOut').addEventListener('click', signOut);
  }

  /* 10. Page text, search-engine data and questions */
  function renderFaq() {
    const s = state.store;
    const questions = [
      ['How do I pay?', "Choose Stripe for a card or PayPal. You finish on that provider's secure page."],
      ['Is my payment information safe?', 'Yes. Card and PayPal details are entered only on Stripe or PayPal, never on this site.'],
      ['Where do the items come from?', 'They are listed on eBay and Facebook Marketplace, and shown here with their condition and price.'],
      ['What is the shipping policy?', s.shippingPolicy],
      ['What is the return policy?', s.returnPolicy]
    ].filter(([, answer]) => answer);

    const list = $('faqList');
    list.replaceChildren();
    questions.forEach(([question, answer]) => {
      const d = make('details');
      d.append(make('summary', null, question), make('p', null, answer));
      list.appendChild(d);
    });
  }

  function renderStoreText() {
    const s = state.store;
    const setText = (id, value) => { if (value) $(id).textContent = value; };
    setText('heroEyebrow', s.heroEyebrow);
    setText('heroTitle', s.heroTitle);
    setText('heroLead', s.heroLead);
    setText('storyBody1', s.storyBody1);
    setText('footName', s.name);
    $('copyright').textContent = '\u00A9 ' + new Date().getFullYear() + ' ' + (s.name || 'Asaeg-o Store') + '. Used and new items.';
    if (s.name) document.title = s.name + ' | Used and new items';
  }

  function injectJsonLd() {
    const s = state.store;
    const name = s.name || 'Asaeg-o Store';
    const siteUrl = s.siteUrl || location.href;
    const data = {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'Organization', name, url: siteUrl, description: s.description || undefined, email: s.contactEmail || undefined },
        { '@type': 'WebSite', name, url: siteUrl },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: siteUrl },
            { '@type': 'ListItem', position: 2, name: 'Shop', item: siteUrl + '#shop' }
          ]
        },
        {
          '@type': 'ItemList',
          name: name + ' items',
          numberOfItems: state.products.length,
          itemListElement: state.products.map((p, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            item: {
              '@type': 'Product',
              name: p.title,
              description: p.description || undefined,
              sku: p.id,
              image: p.image || undefined,
              brand: p.platform ? { '@type': 'Brand', name: platformLabel(p.platform) } : undefined,
              offers: {
                '@type': 'Offer',
                price: Number(p.price).toFixed(2),
                priceCurrency: s.currency || 'USD',
                availability: p.quantity > 0 ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
                itemCondition: p.condition === 'New' ? 'https://schema.org/NewCondition' : 'https://schema.org/UsedCondition',
                url: siteUrl + '#shop'
              }
            }
          }))
        }
      ]
    };
    const el = make('script');
    el.type = 'application/ld+json';
    el.textContent = JSON.stringify(data);
    document.head.appendChild(el);
  }

  function showMessage(text) {
    const grid = $('grid');
    grid.replaceChildren();
    grid.appendChild(make('li', 'empty', text));
    $('count').textContent = '';
  }

  /* 11. Start-up */
  async function init() {
    // Controls that do not depend on data are wired first.
    setupCheckout();
    setupAccountControls();
    setupSearchAndSort();
    setupRailArrows();
    setupLoadMore();

    try {
      const loaded = await loadStore();
      if (!loaded) {
        showMessage('The store is being set up. Please check back soon.');
        renderFaq();
        return;
      }

      state.store = loaded.store;
      state.products = loaded.products;

      renderStoreText();
      buildFilters();
      renderFaq();
      renderRail();
      renderStage();
      setupStageParallax();
      setupDepth();
      injectJsonLd();
      render();
      watchSession();

      if (window.AsaegSupport) window.AsaegSupport.init(state.store.support, getClient);
    } catch (err) {
      showMessage('Items could not be loaded. Please refresh the page.');
    }
  }

  init();
})();
