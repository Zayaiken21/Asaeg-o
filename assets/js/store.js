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

  function normalizeImageUrl(raw) {
    const url = safeUrl(raw);
    if (!url) return '';
    // Convert Google Drive share links into direct view URLs
    const gMatch = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (gMatch) return 'https://drive.google.com/uc?export=view&id=' + gMatch[1];
    const gOpen = url.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/);
    if (gOpen) return 'https://drive.google.com/uc?export=view&id=' + gOpen[1];
    // Convert Dropbox preview links into raw image links
    if (/dropbox\.com\/s\//.test(url) && !/[?&]raw=1/.test(url)) {
      return url.replace(/[?&]dl=[01]/, '') + (url.includes('?') ? '&raw=1' : '?raw=1');
    }
    return url;
  }

  function attachImageRecovery(img, rawUrl, onFinalFail) {
    const cleanUrl = normalizeImageUrl(rawUrl);
    if (!cleanUrl) {
      if (onFinalFail) onFinalFail();
      return;
    }
    let stage = 0;
    img.classList.add('is-loading');
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.addEventListener('load', () => {
      img.classList.remove('is-loading');
    }, { once: false });
    img.addEventListener('error', () => {
      if (stage === 0) {
        // Retry once with default referrer policy (some CDNs reject empty Referer)
        stage = 1;
        img.referrerPolicy = 'strict-origin-when-cross-origin';
        img.src = cleanUrl;
        return;
      }
      if (stage === 1) {
        // Retry original un-normalized URL once in case transform differed
        const orig = safeUrl(rawUrl);
        if (orig && orig !== cleanUrl) {
          stage = 2;
          img.src = orig;
          return;
        }
      }
      img.classList.remove('is-loading');
      if (onFinalFail) onFinalFail();
    });
    img.src = cleanUrl;
    if (img.complete && img.naturalWidth > 0) {
      img.classList.remove('is-loading');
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

  function readMediaForSku(sku) {
    const map = (state.store.productMedia && typeof state.store.productMedia === 'object')
      ? state.store.productMedia
      : {};
    const raw = map[sku];
    if (!raw || typeof raw !== 'object') return null;
    const modelUrl = safeUrl(raw.modelUrl);
    const spinFrames = Array.isArray(raw.spinFrames)
      ? raw.spinFrames.map((f) => ({ url: safeUrl(f && f.url), label: String((f && f.label) || '') })).filter((f) => f.url)
      : [];
    const anglePhotos = Array.isArray(raw.anglePhotos)
      ? raw.anglePhotos.map((f) => ({ url: safeUrl(f && f.url), label: String((f && f.label) || '') })).filter((f) => f.url)
      : [];
    if (!modelUrl && !spinFrames.length && !anglePhotos.length) return null;
    return {
      modelUrl,
      spinFrames,
      anglePhotos,
      spinMode: raw.spinMode === 'pendulum' ? 'pendulum' : 'loop'
    };
  }

  function mapRow(row) {
    const offers = buildOffersForItem(row);
    const title = row.title || '';
    const condition = row.condition || '';
    const platform = row.platform || 'Other';
    const description = row.description || '';
    const id = row.sku;
    return {
      id,
      title,
      price: Number(row.price),
      quantity: Number(row.quantity) || 0,
      condition,
      platform,
      description,
      image: normalizeImageUrl(row.image_url),
      rawImage: safeUrl(row.image_url),
      sourceUrl: safeUrl(row.source_url),
      affiliateUrl: safeUrl(row.affiliate_url),
      stripeLink: safeUrl(row.stripe_link),
      offers,
      media: readMediaForSku(id),
      _search: [title, description, id, condition, platform].join(' ').toLowerCase()
    };
  }

  const CACHE_KEY = 'asaeg_catalog_v1';
  const CACHE_TTL_MS = 5 * 60 * 1000;

  function readCachedStore() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.rows) || !parsed.ts) return null;
      return {
        store: parsed.store || {},
        rows: parsed.rows,
        fresh: (Date.now() - parsed.ts) < CACHE_TTL_MS
      };
    } catch {
      return null;
    }
  }

  function writeCachedStore(store, rows) {
    try {
      // Cache compact snapshot (skip huge arrays >1200 to stay well under localStorage quota)
      if (!Array.isArray(rows) || rows.length > 1200) return;
      localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), store, rows }));
    } catch {
      /* ignore quota / private-browsing storage errors */
    }
  }

  async function fetchAllPublishedProducts(c) {
    const CHUNK = 500;
    const COLS = 'sku,title,price,quantity,condition,platform,description,image_url,source_url,stripe_link,affiliate_url,created_at';
    const all = [];
    for (let from = 0; from < 5000; from += CHUNK) {
      const res = await c.from('products')
        .select(COLS)
        .eq('published', true)
        .order('created_at', { ascending: false })
        .range(from, from + CHUNK - 1);
      if (res.error) throw res.error;
      const batch = res.data || [];
      all.push(...batch);
      if (batch.length < CHUNK) break;
    }
    return all;
  }

  async function loadStore() {
    const c = await getClient();
    if (!c) return null;
    const [settings, rows] = await Promise.all([
      c.from('store_settings').select('settings').eq('id', 1).maybeSingle(),
      fetchAllPublishedProducts(c)
    ]);
    if (settings.error) throw settings.error;
    state.store = (settings.data && settings.data.settings) || {};
    writeCachedStore(state.store, rows);
    return {
      store: state.store,
      products: rows.map(mapRow)
    };
  }

  function makeProductImage(item, eager, className) {
    const raw = item.rawImage || item.image;
    if (!raw) return makeFallbackMedia(item.title);
    const img = make('img', className || '');
    img.alt = item.title + (item.condition ? ' – ' + item.condition : '');
    img.loading = eager ? 'eager' : 'lazy';
    if (eager) img.fetchPriority = 'high';
    attachImageRecovery(img, raw, () => {
      const parent = img.parentNode;
      if (parent) parent.replaceChild(makeFallbackMedia(item.title), img);
    });
    return img;
  }

  function makeFallbackMedia(title) {
    const box = make('div', 'media-fallback');
    box.setAttribute('aria-hidden', 'true');
    const initial = (title || 'A').trim().charAt(0).toUpperCase();
    box.append(document.createTextNode(initial), make('span', '', 'Image coming soon'));
    return box;
  }

  function cardMediaLabel(item) {
    if (!item.media) return '';
    if (item.media.modelUrl) return '3D View';
    if (item.media.spinFrames.length > 1) return '360° View';
    if (item.media.anglePhotos.length > 0) return item.media.anglePhotos.length + ' Angles';
    return '';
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
    const mediaTag = cardMediaLabel(item);
    const metaParts = [item.condition, platformLabel(item.platform), mediaTag, item.id].filter(Boolean);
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

  let activeMediaHandle = null;
  function disposeActiveMedia() {
    if (activeMediaHandle && typeof activeMediaHandle.dispose === 'function') {
      activeMediaHandle.dispose();
    }
    activeMediaHandle = null;
  }

  /* Product Detail: Photo / 360° Spin / Multi-Angle / 3D View + Price Compare */
  function mountDetailStage(item, mode) {
    disposeActiveMedia();
    const stage = $('pmStage');
    const anglesBox = $('pmAngles');
    const note = $('pmNote');
    const tabs = $('pmTabs');
    if (!stage) return;

    tabs.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    });

    const m = item.media;
    const allAngles = [];
    if (item.image) allAngles.push({ url: item.image, label: 'Primary' });
    if (m && m.anglePhotos.length) {
      m.anglePhotos.forEach((p) => {
        if (!allAngles.some((x) => x.url === p.url)) allAngles.push(p);
      });
    }

    anglesBox.hidden = true;
    anglesBox.replaceChildren();
    stage.className = 'pm-stage';

    if (mode === '3d') {
      stage.classList.add('is-interactive');
      note.textContent = 'Drag to rotate · Scroll or pinch to zoom';
      if (window.AsaegViewer3D) {
        activeMediaHandle = window.AsaegViewer3D.mountModelViewer(stage, {
          modelUrl: m && m.modelUrl ? m.modelUrl : '',
          imageUrl: item.image,
          autoRotate: false,
          item: {
            id: item.id,
            title: item.title,
            condition: item.condition,
            platform: platformLabel(item.platform),
            priceLabel: money(item.price)
          },
          onInspect: item.image ? () => openFullPhoto({ title: item.title, condition: item.condition, image: item.image }) : null
        });
      } else {
        stage.replaceChildren(make('div', 'empty', 'Loading 3D view…'));
        const retry = setInterval(() => {
          if (state.detailItem !== item || !$('productModal').open) { clearInterval(retry); return; }
          if (window.AsaegViewer3D) {
            clearInterval(retry);
            mountDetailStage(item, '3d');
          }
        }, 120);
        setTimeout(() => clearInterval(retry), 6000);
      }
      return;
    }

    if (mode === 'spin' && m && m.spinFrames.length > 1) {
      stage.classList.add('is-interactive');
      note.textContent = 'Drag left or right to rotate · Tap Full photo to zoom';
      if (window.AsaegSpinViewer) {
        activeMediaHandle = window.AsaegSpinViewer.mountSpinViewer(stage, {
          frames: m.spinFrames,
          spinMode: m.spinMode,
          title: item.title,
          autoPlay: false,
          onInspect: (frame) => openFullPhoto({
            title: item.title,
            condition: frame.label || item.condition,
            image: frame.url
          })
        });
      }
      return;
    }

    // Standard Photo / Angles mode (100% uncropped & unaltered)
    const showPhoto = (photoObj) => {
      stage.replaceChildren();
      if (photoObj && photoObj.url) {
        const zoomBtn = make('button', 'pm-photo-btn');
        zoomBtn.type = 'button';
        zoomBtn.setAttribute('aria-label', 'View full-resolution photo of ' + item.title);
        const img = make('img');
        img.alt = item.title + (photoObj.label ? ' – ' + photoObj.label : (item.condition ? ' – ' + item.condition : ''));
        attachImageRecovery(img, photoObj.url, () => {
          stage.replaceChildren(makeFallbackMedia(item.title));
          note.textContent = 'Photo unavailable right now';
        });
        zoomBtn.appendChild(img);
        zoomBtn.addEventListener('click', () => openFullPhoto({
          title: item.title,
          condition: photoObj.label || item.condition,
          image: photoObj.url
        }));
        stage.appendChild(zoomBtn);
        note.textContent = (photoObj.label ? photoObj.label + ' · ' : 'Original photo · ') + 'Tap to zoom full size';
      } else {
        stage.appendChild(makeFallbackMedia(item.title));
        note.textContent = 'Photo unavailable right now';
      }
    };

    showPhoto(allAngles[0] || null);

    if (allAngles.length > 1) {
      anglesBox.hidden = false;
      allAngles.forEach((p, idx) => {
        const tb = make('button', 'pm-angle-thumb');
        tb.type = 'button';
        tb.setAttribute('aria-pressed', String(idx === 0));
        tb.setAttribute('aria-label', p.label || ('View photo ' + (idx + 1)));
        const ti = make('img');
        ti.alt = '';
        ti.loading = 'lazy';
        attachImageRecovery(ti, p.url, () => {
          tb.hidden = true;
        });
        tb.appendChild(ti);
        tb.addEventListener('click', () => {
          anglesBox.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', 'false'));
          tb.setAttribute('aria-pressed', 'true');
          showPhoto(p);
        });
        anglesBox.appendChild(tb);
      });
    }
  }

  function openProductDetail(item) {
    state.detailItem = item;
    const stock = stockInfo(item.quantity);
    const m = item.media;

    const tabs = $('pmTabs');
    tabs.replaceChildren();
    const modes = [];
    const has3dModel = Boolean(m && m.modelUrl);
    if (has3dModel) modes.push(['3d', '3D View', false]);
    if (m && m.spinFrames.length > 1) modes.push(['spin', '360° Spin', false]);
    const angleCount = (m && m.anglePhotos.length) ? m.anglePhotos.length + (item.image ? 1 : 0) : 0;
    modes.push(['photo', angleCount > 1 ? 'Photos (' + angleCount + ')' : 'Photo', false]);
    if (!has3dModel) modes.push(['3d-off', '3D unavailable', true]);

    modes.forEach(([key, label, isDisabled]) => {
      const b = make('button', 'pm-tab' + (isDisabled ? ' is-unavailable' : ''), label);
      b.type = 'button';
      b.role = 'tab';
      b.dataset.mode = key;
      b.setAttribute('aria-selected', 'false');
      if (isDisabled) {
        b.disabled = true;
        b.title = '3D view is unavailable right now for this item.';
      } else {
        b.addEventListener('click', () => mountDetailStage(item, key));
      }
      tabs.appendChild(b);
    });

    const initialMode = has3dModel ? '3d' : ((m && m.spinFrames.length > 1) ? 'spin' : 'photo');
    mountDetailStage(item, initialMode);

    $('pmMeta').textContent = [item.condition, platformLabel(item.platform), 'SKU ' + item.id].filter(Boolean).join(' · ');
    $('pmTitle').textContent = item.title;

    const promos = window.AsaegPromos;
    const directPct = promos ? promos.getDirectDiscountPercent() : 0;
    const finalPrice = directPct ? promos.discountedPrice(item.price) : item.price;

    $('pmPrice').textContent = money(finalPrice);
    const promoNote = $('pmPromoNote');
    if (promoNote) {
      if (directPct > 0) {
        promoNote.hidden = false;
        promoNote.textContent = directPct + '% home screen reward applied (was ' + money(item.price) + ') · Direct store only, partner stores excluded.';
      } else {
        promoNote.hidden = true;
        promoNote.textContent = '';
      }
    }

    const stockEl = $('pmStock');
    stockEl.textContent = stock.text + (item.quantity > 0 ? ' (' + item.quantity + ' available)' : '');
    stockEl.className = 'pm-stock ' + stock.cls;

    $('pmDesc').textContent = item.description || 'Inspected, condition-graded, and ready to ship. Select direct checkout below or compare against our partner marketplace listings.';

    const buyBtn = $('pmBuyBtn');
    buyBtn.disabled = stock.out;
    buyBtn.textContent = stock.out ? 'Sold out' : 'Buy direct — ' + money(finalPrice);
    buyBtn.onclick = () => {
      $('productModal').close();
      openCheckout(item);
    };

    const shareBtn = $('pmShareBtn');
    if (shareBtn) {
      shareBtn.textContent = 'Copy link';
      shareBtn.onclick = () => copyItemLink(item, shareBtn);
    }

    const url = new URL(location.href);
    url.searchParams.set('item', item.id);
    history.replaceState(null, '', url.pathname + url.search + url.hash);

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

    const pmShipHint = $('pmShipHint');
    const com = getCommerceConfig();
    if (pmShipHint) {
      if (com.freeThreshold > 0) {
        if (finalPrice >= com.freeThreshold) {
          pmShipHint.hidden = false;
          pmShipHint.textContent = 'Qualifies for free standard shipping';
        } else {
          pmShipHint.hidden = false;
          pmShipHint.textContent = 'Free standard shipping on orders over ' + money(com.freeThreshold);
        }
      } else {
        pmShipHint.hidden = true;
      }
    }
    const pmShipDetail = $('pmShipDetail');
    if (pmShipDetail) {
      const rateLines = com.rates.map((r) => {
        const priceLabel = r.price === 0 ? 'Free' : money(r.price);
        return r.label + ': ' + priceLabel + (r.eta ? ' (' + r.eta + ')' : '');
      });
      if (com.freeThreshold > 0) {
        rateLines.push('Free standard shipping on orders over ' + money(com.freeThreshold) + '.');
      }
      pmShipDetail.textContent = rateLines.join(' · ');
    }

    const upsellBox = $('pmUpsell');
    const upsellList = $('pmUpsellList');
    if (upsellBox && upsellList) {
      const candidates = state.products
        .filter((p) => p.id !== item.id && p.quantity > 0)
        .sort((a, b) => {
          const sameA = a.platform === item.platform ? -1 : 0;
          const sameB = b.platform === item.platform ? -1 : 0;
          if (sameA !== sameB) return sameA - sameB;
          return Math.abs(a.price - item.price) - Math.abs(b.price - item.price);
        })
        .slice(0, 3);
      upsellList.replaceChildren();
      if (candidates.length) {
        candidates.forEach((u) => {
          const btn = make('button', 'pm-upsell-card');
          btn.type = 'button';
          btn.setAttribute('aria-label', 'View ' + u.title);
          const th = make('div', 'pm-upsell-thumb');
          th.appendChild(makeProductImage(u, false));
          const meta = make('div', 'pm-upsell-meta');
          meta.append(
            make('span', 'pm-upsell-name', u.title),
            make('span', 'pm-upsell-price mono-num', money(u.price))
          );
          btn.append(th, meta);
          btn.addEventListener('click', () => openProductDetail(u));
          upsellList.appendChild(btn);
        });
        upsellBox.hidden = false;
      } else {
        upsellBox.hidden = true;
      }
    }

    const pmDlg = $('productModal');
    pmDlg.showModal();
    pmDlg.scrollTop = 0;
  }

  function copyItemLink(item, btn) {
    const isStaticSubpath = /\.github\.io$/i.test(location.hostname);
    const shareUrl = isStaticSubpath
      ? new URL('?item=' + encodeURIComponent(item.id), location.href.split('#')[0].split('?')[0])
      : new URL(location.origin + '/item/' + encodeURIComponent(item.id));
    const text = shareUrl.toString();
    const done = () => {
      btn.textContent = 'Link copied';
      setTimeout(() => { if (btn.isConnected) btn.textContent = 'Copy link'; }, 1800);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => {});
    } else {
      const ta = make('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch {}
      ta.remove();
    }
  }

  function openFullPhoto(item) {
    if (!item || !item.image) return;
    let d = $('photoBox');
    if (!d) {
      d = make('dialog', 'photo-box');
      d.id = 'photoBox';
      d.setAttribute('aria-label', 'Full-size product photo');
      d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
      document.body.appendChild(d);
    }
    const closeBtn = make('button', 'photo-box-close', 'Close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close full-size photo');
    closeBtn.addEventListener('click', () => d.close());

    const img = make('img');
    img.alt = item.title + (item.condition ? ' – ' + item.condition : '') + ' (original unedited photo)';
    attachImageRecovery(img, item.image, () => {
      const box = make('div', 'media-fallback');
      box.append(document.createTextNode((item.title || 'A').charAt(0).toUpperCase()), make('span', '', 'Photo unavailable'));
      if (img.parentNode) img.parentNode.replaceChild(box, img);
    });

    const caption = make('p', 'photo-box-caption', [item.title, item.condition].filter(Boolean).join(' · '));
    d.replaceChildren(closeBtn, img, caption);
    d.showModal();
  }

  function setupProductModal() {
    const dlg = $('productModal');
    if (!dlg) return;
    const onClose = () => {
      disposeActiveMedia();
      const url = new URL(location.href);
      if (url.searchParams.has('item')) {
        url.searchParams.delete('item');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    };
    $('pmClose').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', onClose);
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
      (!q || (p._search || '').includes(q))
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
    const frag = document.createDocumentFragment();
    const end = Math.min(shown + PAGE_SIZE, current.length);
    for (let i = shown; i < end; i++) {
      frag.appendChild(buildCard(current[i], i < 3));
    }
    grid.appendChild(frag);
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
    const btn = $('more');
    btn.addEventListener('click', appendBatch);
    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting) && shown < current.length) {
          appendBatch();
        }
      }, { rootMargin: '600px 0px' });
      obs.observe(btn);
    }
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

  /* Guest-First Checkout with Taxes, Shipping Rates & Order Recording */
  const ORDER_MARKER = '[ORDER] ';

  function getCommerceConfig() {
    const c = (state.store.commerce && typeof state.store.commerce === 'object') ? state.store.commerce : {};
    const taxEnabled = c.taxEnabled !== false;
    const taxRate = Number.isFinite(Number(c.taxRate)) && Number(c.taxRate) >= 0 ? Number(c.taxRate) : 8.875;
    const taxLabel = String(c.taxLabel || 'Sales tax').trim() || 'Sales tax';
    const taxOnShipping = c.taxOnShipping === true;
    const freeThreshold = Number.isFinite(Number(c.freeShippingThreshold)) && Number(c.freeShippingThreshold) > 0
      ? Number(c.freeShippingThreshold)
      : 0;
    const defaultRates = [
      { id: 'standard', label: 'Standard', price: 7.95, eta: '3–5 business days' },
      { id: 'express', label: 'Express', price: 16.95, eta: '1–2 business days' },
      { id: 'pickup', label: 'Local Pickup', price: 0, eta: 'Free · Email pickup' }
    ];
    const rates = Array.isArray(c.shippingRates) && c.shippingRates.length
      ? c.shippingRates
          .map((r, i) => ({
            id: String((r && r.id) || ('rate-' + i)),
            label: String((r && r.label) || 'Shipping').trim(),
            price: Math.max(0, Number(r && r.price) || 0),
            eta: String((r && r.eta) || '').trim()
          }))
          .filter((r) => r.label)
      : defaultRates;
    return { taxEnabled, taxRate, taxLabel, taxOnShipping, freeThreshold, rates };
  }

  let checkoutQty = 1;
  let selectedShipId = 'standard';

  function roundMoney(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function checkoutPricing(item) {
    const com = getCommerceConfig();
    const maxQty = Math.max(1, Number(item.quantity) || 1);
    const qty = Math.min(Math.max(1, checkoutQty), maxQty);
    const unitPrice = Number(item.price) || 0;
    const subtotal = roundMoney(unitPrice * qty);

    const promos = window.AsaegPromos;
    const pct = promos ? promos.getDirectDiscountPercent() : 0;
    const discountedUnit = pct > 0 ? promos.discountedPrice(unitPrice) : unitPrice;
    const discountedSubtotal = roundMoney(discountedUnit * qty);
    const savings = Math.max(0, roundMoney(subtotal - discountedSubtotal));
    const code = promos ? promos.getHomeScreenCode() : 'HOME5';

    const shipOpt = com.rates.find((r) => r.id === selectedShipId) || com.rates[0];
    const qualifiesFree = com.freeThreshold > 0 && discountedSubtotal >= com.freeThreshold && shipOpt.id === 'standard';
    const shipping = qualifiesFree ? 0 : roundMoney(shipOpt.price);

    const taxable = discountedSubtotal + (com.taxOnShipping ? shipping : 0);
    const tax = com.taxEnabled && com.taxRate > 0 ? roundMoney(taxable * (com.taxRate / 100)) : 0;
    const total = roundMoney(discountedSubtotal + shipping + tax);

    return {
      qty, maxQty, unitPrice, subtotal, pct, discountedSubtotal, savings, code,
      shipOpt, shipping, qualifiesFree, freeThreshold: com.freeThreshold,
      taxEnabled: com.taxEnabled, taxRate: com.taxRate, taxLabel: com.taxLabel, tax, total
    };
  }

  function renderShippingOptions(item) {
    const com = getCommerceConfig();
    const box = $('shipOpts');
    if (!box) return;
    if (!com.rates.some((r) => r.id === selectedShipId)) selectedShipId = com.rates[0].id;

    box.replaceChildren();
    const promos = window.AsaegPromos;
    const pct = promos ? promos.getDirectDiscountPercent() : 0;
    const discUnit = pct > 0 ? promos.discountedPrice(Number(item.price) || 0) : (Number(item.price) || 0);
    const discSub = roundMoney(discUnit * checkoutQty);

    com.rates.forEach((rate) => {
      const label = make('label', 'ship-opt');
      const input = make('input');
      input.type = 'radio';
      input.name = 'shipMethod';
      input.value = rate.id;
      input.checked = rate.id === selectedShipId;
      input.addEventListener('change', () => {
        selectedShipId = rate.id;
        refreshCheckoutTotals();
      });
      const isFree = rate.price === 0 || (com.freeThreshold > 0 && discSub >= com.freeThreshold && rate.id === 'standard');
      const top = make('div', 'ship-opt-top');
      top.append(make('span', '', rate.label), make('span', 'ship-opt-price', isFree ? 'Free' : money(rate.price)));
      label.append(input, top);
      if (rate.eta) label.append(make('span', 'ship-opt-sub', isFree && rate.price > 0 ? 'Free over ' + money(com.freeThreshold) : rate.eta));
      box.appendChild(label);
    });
  }

  function refreshCheckoutTotals() {
    const item = state.selected;
    if (!item) return;
    const pr = checkoutPricing(item);
    checkoutQty = pr.qty;

    if ($('sumQty')) $('sumQty').textContent = String(pr.qty);
    if ($('qtyDec')) $('qtyDec').disabled = pr.qty <= 1;
    if ($('qtyInc')) $('qtyInc').disabled = pr.qty >= pr.maxQty;

    $('sumPrice').textContent = money(pr.subtotal);
    if ($('sumShipLabel')) $('sumShipLabel').textContent = 'Shipping (' + pr.shipOpt.label + ')';
    $('sumShip').textContent = pr.shipping === 0 ? 'Free' : money(pr.shipping);

    const taxRow = $('sumTaxRow');
    if (taxRow) {
      taxRow.hidden = !(pr.taxEnabled && pr.taxRate > 0);
      if (!taxRow.hidden) {
        $('sumTaxLabel').textContent = pr.taxLabel + ' (' + pr.taxRate + '%)';
        $('sumTax').textContent = money(pr.tax);
      }
    }

    $('sumTotal').textContent = money(pr.total);
    if ($('sumTopTotal')) $('sumTopTotal').textContent = money(pr.total);

    const discRow = $('sumDiscountRow');
    const codeNote = $('sumCodeNote');
    if (discRow) {
      discRow.hidden = !(pr.pct > 0 && pr.savings > 0);
      if (!discRow.hidden) {
        $('sumDiscountLabel').textContent = 'App reward (-' + pr.pct + '%)';
        $('sumDiscountVal').textContent = '-' + money(pr.savings);
      }
    }
    if (codeNote) {
      codeNote.hidden = !(pr.pct > 0);
      if (!codeNote.hidden) {
        codeNote.textContent = 'Home screen reward code: ' + pr.code + ' · Direct Asaeg-o orders only.';
      }
    }

    const freeHint = $('sumFreeShipHint');
    if (freeHint) {
      if (pr.freeThreshold > 0 && pr.discountedSubtotal < pr.freeThreshold && pr.shipOpt.id === 'standard') {
        freeHint.hidden = false;
        freeHint.textContent = 'Add ' + money(pr.freeThreshold - pr.discountedSubtotal) + ' for free standard shipping';
      } else if (pr.qualifiesFree) {
        freeHint.hidden = false;
        freeHint.textContent = 'Free standard shipping unlocked';
      } else {
        freeHint.hidden = true;
      }
    }

    const addrWrap = $('ckAddrWrap');
    if (addrWrap) addrWrap.hidden = pr.shipOpt.id === 'pickup';

    const goBtn = $('continue');
    if (goBtn && !goBtn.disabled) {
      goBtn.textContent = 'Pay ' + money(pr.total) + ' securely';
    }
    updateNext();
  }

  function paypalUrl(item, pr, orderId) {
    const params = new URLSearchParams({
      cmd: '_xclick',
      business: state.store.paypalBusiness,
      item_name: item.title + (pr.pct > 0 ? ' (' + pr.pct + '% App Reward)' : ''),
      item_number: item.id,
      custom: orderId,
      quantity: String(pr.qty),
      amount: (pr.discountedSubtotal / pr.qty).toFixed(2),
      shipping: pr.shipping.toFixed(2),
      tax: pr.tax.toFixed(2),
      currency_code: state.store.currency || 'USD'
    });
    return 'https://www.paypal.com/cgi-bin/webscr?' + params.toString();
  }

  function updateNext() {
    const choice = document.querySelector('input[name="pay"]:checked');
    const note = $('nextNote');
    if (!note) return;
    note.replaceChildren();
    if (!choice) {
      note.textContent = 'Online checkout is temporarily unavailable for this item. Check our partner store links or contact Help.';
      return;
    }
    const pr = state.selected ? checkoutPricing(state.selected) : null;
    let text = choice.value === 'stripe'
      ? "You'll finish payment securely on Stripe."
      : "You'll finish payment securely on PayPal (guest card OK).";
    if (choice.value === 'stripe' && pr) {
      text += ' Total with shipping & tax: ' + money(pr.total) + (pr.pct > 0 ? ' · Code: ' + pr.code : '') + '.';
    } else if (choice.value === 'paypal' && pr) {
      text += ' Exact subtotal, shipping & tax (' + money(pr.total) + ') carry over automatically.';
    }
    note.append(make('strong', '', 'Next: '), text);
  }

  function setCkErr(text) {
    const el = $('ckErr');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
  }

  function openCheckout(item) {
    if (window.AsaegAnalytics) window.AsaegAnalytics.track('buy', item.id);
    state.selected = item;
    checkoutQty = 1;
    const stock = stockInfo(item.quantity);
    setCkErr('');

    const thumb = $('sumThumb');
    thumb.replaceChildren(makeProductImage(item, true));

    $('sumName').textContent = item.title;
    $('sumMeta').textContent = [item.condition, platformLabel(item.platform)].filter(Boolean).join(' · ');
    $('sumStock').textContent = stock.text;
    $('sumItemId').textContent = 'SKU ' + item.id;

    renderShippingOptions(item);

    const options = [
      {
        value: 'stripe',
        title: 'Card · Stripe',
        desc: 'Visa, Mastercard, Amex, Apple Pay & Google Pay.',
        ok: Boolean(item.stripeLink),
        off: 'Card checkout unavailable'
      },
      {
        value: 'paypal',
        title: 'PayPal',
        desc: 'Balance, bank, or card as guest.',
        ok: Boolean(state.store.paypalBusiness),
        off: 'PayPal unavailable'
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
    refreshCheckoutTotals();

    const dlg = $('checkout');
    dlg.showModal();
    dlg.scrollTop = 0;
  }

  async function recordOrder(item, pr, paymentMethod, customer) {
    const orderId = 'ORD-' + Date.now().toString(36).toUpperCase().slice(-6);
    const payloadObj = {
      orderId,
      sku: String(item.id || '').slice(0, 48),
      title: String(item.title || '').slice(0, 120),
      qty: pr.qty,
      unitPrice: pr.unitPrice,
      subtotal: pr.subtotal,
      discountPct: pr.pct,
      discount: pr.savings,
      shippingMethod: String(pr.shipOpt.label || '').slice(0, 40),
      shipping: pr.shipping,
      taxRate: pr.taxEnabled ? pr.taxRate : 0,
      tax: pr.tax,
      total: pr.total,
      paymentMethod,
      phone: String(customer.phone || '').slice(0, 32),
      address: pr.shipOpt.id === 'pickup' ? 'Local Pickup' : String(customer.fullAddress || '').slice(0, 180),
      status: 'pending'
    };
    const msg = ORDER_MARKER + JSON.stringify(payloadObj);
    const row = {
      name: customer.name.slice(0, 120),
      email: customer.email.slice(0, 200),
      message: msg,
      page_url: String(location.href || '').slice(0, 500),
      forward_email: true
    };
    try {
      const c = await getClient();
      if (c) {
        await c.from('support_messages').insert(row);
        try {
          await c.rpc('register_order_tracking', {
            p_order_id: orderId,
            p_item_title: payloadObj.title,
            p_sku: payloadObj.sku
          });
        } catch {
          /* ignore if order_tracking SQL upgrade has not been run yet */
        }
      }
    } catch {
      /* never block payment redirect on transient log failure */
    }
    return orderId;
  }

  function setupCheckout() {
    if ($('qtyDec')) {
      $('qtyDec').addEventListener('click', () => {
        if (!state.selected || checkoutQty <= 1) return;
        checkoutQty -= 1;
        renderShippingOptions(state.selected);
        refreshCheckoutTotals();
      });
    }
    if ($('qtyInc')) {
      $('qtyInc').addEventListener('click', () => {
        if (!state.selected) return;
        const maxQty = Math.max(1, Number(state.selected.quantity) || 1);
        if (checkoutQty >= maxQty) return;
        checkoutQty += 1;
        renderShippingOptions(state.selected);
        refreshCheckoutTotals();
      });
    }

    $('continue').addEventListener('click', async () => {
      const choice = document.querySelector('input[name="pay"]:checked');
      if (!choice || !state.selected) return;
      const pr = checkoutPricing(state.selected);

      const name = ($('ckName').value || '').trim();
      const email = ($('ckEmail').value || '').trim();
      const phone = ($('ckPhone') ? $('ckPhone').value : '').trim();
      const phoneDigits = phone.replace(/\D/g, '');
      const address = ($('ckAddress').value || '').trim();
      const city = ($('ckCity').value || '').trim();
      const stateVal = ($('ckState').value || '').trim();
      const zip = ($('ckZip').value || '').trim();

      if (!name) { setCkErr('Please enter your full name.'); $('ckName').focus(); return; }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setCkErr('Please enter a valid email for your receipt.'); $('ckEmail').focus(); return; }
      if (phoneDigits.length < 7) { setCkErr('Please enter a valid phone number for shipping updates.'); if ($('ckPhone')) $('ckPhone').focus(); return; }
      if (pr.shipOpt.id !== 'pickup' && (!address || !city || !zip)) {
        setCkErr('Please enter your shipping address, city, and ZIP code.');
        if (!address) $('ckAddress').focus();
        else if (!city) $('ckCity').focus();
        else $('ckZip').focus();
        return;
      }

      setCkErr('');
      const btn = $('continue');
      btn.disabled = true;
      btn.textContent = 'Preparing secure checkout...';

      const fullAddress = [address, [city, stateVal].filter(Boolean).join(', '), zip].filter(Boolean).join(' · ');
      const orderId = await recordOrder(state.selected, pr, choice.value, { name, email, phone, fullAddress });

      // Permanently retire the one-time 5% Home Screen reward after its first use
      if (pr.pct > 0 && window.AsaegPromos && window.AsaegPromos.markHomeScreenRewardUsed) {
        window.AsaegPromos.markHomeScreenRewardUsed();
      }

      if (window.AsaegAnalytics) {
        window.AsaegAnalytics.track('checkout', choice.value + ' | ' + state.selected.id + ' | $' + pr.total.toFixed(2));
      }

      window.location.href = choice.value === 'stripe'
        ? state.selected.stripeLink
        : paypalUrl(state.selected, pr, orderId);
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
      : 'Optional—sign in to view and manage your account details.';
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
      ['Are the product photos real and unedited?',
        'Yes. Every product photo on Asaeg-o is displayed uncropped and without color filters inside a neutral frame so you can verify exact condition before you buy. Tap any item photo to inspect it full size.'],
      ['How do direct checkout and partner store price comparisons work?',
        'Items available directly on Asaeg-o can be purchased via encrypted Stripe or PayPal guest checkout. When an item is also listed on our eBay, Amazon, or Walmart storefronts, we display those listings side-by-side so you can pick the lowest total price, preferred shipping speed, or buyer protection.'],
      ['What do the item condition grades mean?',
        'New items are unused with original packaging when noted. Open Box / Like New items show little to no wear and are tested. Good items have light cosmetic signs of use and work as intended. Fair items have visible wear clearly pictured in the unedited listing photos.'],
      ['Is my payment information safe with guest checkout?',
        'Yes. You never need to create an account to buy. All direct card and PayPal details are entered exclusively on Stripe or PayPal’s encrypted checkout pages—never processed or stored on our servers.'],
      ['Do you earn a commission on eBay, Amazon, or Walmart links?',
        'Yes. When you click through to our partner marketplace listings and complete a qualifying purchase, Asaeg-o may earn a small referral commission at zero additional cost to you.'],
      ['What is your shipping and return policy?',
        (s.shippingPolicy || 'Orders ship within 1–2 business days with tracking across Direct, eBay, Amazon, and Walmart.') + ' ' + (s.returnPolicy || 'We offer a unified 30-day return policy for a full refund across every store. Simply ship the item back in the condition received—we pay for the prepaid return shipping label back to us. Refunds are issued within 2–5 business days after receipt and inspection.')]
    ];
  }

  function renderFaq() {
    const list = $('faqList');
    if (!list) return;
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
      const digits = String(raw || '').replace(/\D/g, '');
      if (digits.length === 10) return '+1 (' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6);
      if (digits.length === 11 && digits[0] === '1') {
        return '+1 (' + digits.slice(1, 4) + ') ' + digits.slice(4, 7) + '-' + digits.slice(7);
      }
      return raw;
    };
    const phone = s.support && s.support.phone ? String(s.support.phone).trim() : '';
    if (phone) {
      const digits = phone.replace(/\D/g, '');
      const telTarget = digits.length === 10 ? '+1' + digits : (digits.length === 11 && digits[0] === '1' ? '+' + digits : phone.replace(/[^\d+]/g, ''));
      const a = make('a', 'foot-phone', formatPhone(phone));
      a.href = 'tel:' + telTarget;
      contact.appendChild(a);
    }

    const title = storeName + ' – Verified Deals: Direct, eBay, Amazon & Walmart';
    document.title = title;
    const desc = s.description || 'Shop inspected new and pre-owned deals with real unedited photos and live stock. Buy direct via Stripe or PayPal, or compare eBay, Amazon & Walmart prices.';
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
    const siteUrl = (safeUrl(s.siteUrl) || (location.origin + location.pathname)).replace(/\/$/, '') + '/';
    const links = s.storeLinks || {};
    const sameAs = [safeUrl(links.ebay), safeUrl(links.amazon), safeUrl(links.walmart)].filter(Boolean);
    const phone = s.support && s.support.phone ? String(s.support.phone).trim() : '';
    const priceValidUntil = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);

    const data = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'OnlineStore',
          '@id': siteUrl + '#store',
          name,
          url: siteUrl,
          logo: new URL('assets/images/og_share_banner_1798313153166.jpg', location.href).href,
          description: s.description || 'Verified new and pre-owned goods with unedited condition photos, sold direct and compared across eBay, Amazon, and Walmart.',
          email: s.contactEmail || undefined,
          telephone: phone || undefined,
          sameAs: sameAs.length ? sameAs : undefined,
          contactPoint: (s.contactEmail || phone) ? {
            '@type': 'ContactPoint',
            contactType: 'customer service',
            email: s.contactEmail || undefined,
            telephone: phone || undefined,
            availableLanguage: 'English'
          } : undefined
        },
        {
          '@type': 'WebSite',
          '@id': siteUrl + '#website',
          name,
          url: siteUrl,
          publisher: { '@id': siteUrl + '#store' },
          potentialAction: {
            '@type': 'SearchAction',
            target: {
              '@type': 'EntryPoint',
              urlTemplate: siteUrl + '?q={search_term_string}#shop'
            },
            'query-input': 'required name=search_term_string'
          }
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: siteUrl },
            { '@type': 'ListItem', position: 2, name: 'Shop all items', item: siteUrl + '#shop' },
            { '@type': 'ListItem', position: 3, name: 'Partner stores', item: siteUrl + '#marketplaces' },
            { '@type': 'ListItem', position: 4, name: 'Condition guide', item: siteUrl + '#conditions' }
          ]
        },
        {
          '@type': 'HowTo',
          name: 'How to compare prices and buy from Asaeg-o Store',
          description: 'Inspect unedited photos, compare direct vs eBay, Amazon, and Walmart pricing, and check out as a guest.',
          step: [
            { '@type': 'HowToStep', position: 1, name: 'Inspect the unedited photo & grade', text: 'Tap any item to view full-resolution uncropped photography, SKU, condition grade, and live stock availability.' },
            { '@type': 'HowToStep', position: 2, name: 'Compare direct vs partner stores', text: 'Review our direct price alongside official eBay, Amazon, or Walmart listings whenever available.' },
            { '@type': 'HowToStep', position: 3, name: 'Check out securely as a guest', text: 'Pay on Stripe, PayPal, or your preferred marketplace with buyer protection and no forced sign-up.' }
          ]
        },
        {
          '@type': 'ItemList',
          name: name + ' live catalog',
          numberOfItems: state.products.length,
          itemListElement: state.products.slice(0, 50).map((p, i) => {
            const pricedOffers = p.offers.filter((o) => o.price !== null);
            const prices = [p.price, ...pricedOffers.map((o) => o.price)];
            const lowPrice = Math.min(...prices);
            const highPrice = Math.max(...prices);
            const currency = s.currency || 'USD';
            const conditionUrl = p.condition === 'New'
              ? 'https://schema.org/NewCondition'
              : (p.condition === 'Refurbished' ? 'https://schema.org/RefurbishedCondition' : 'https://schema.org/UsedCondition');
            const availabilityUrl = p.quantity > 0 ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut';
            const itemUrl = /\.github\.io$/i.test(location.hostname)
              ? new URL('?item=' + encodeURIComponent(p.id), location.href.split('#')[0].split('?')[0]).href
              : location.origin + '/item/' + encodeURIComponent(p.id);

            const directOffer = {
              '@type': 'Offer',
              price: Number(p.price).toFixed(2),
              priceCurrency: currency,
              priceValidUntil,
              availability: availabilityUrl,
              itemCondition: conditionUrl,
              url: itemUrl,
              seller: { '@id': siteUrl + '#store' }
            };

            const offersNode = pricedOffers.length > 0
              ? {
                  '@type': 'AggregateOffer',
                  lowPrice: lowPrice.toFixed(2),
                  highPrice: highPrice.toFixed(2),
                  offerCount: prices.length,
                  priceCurrency: currency,
                  offers: [
                    directOffer,
                    ...pricedOffers.map((o) => ({
                      '@type': 'Offer',
                      price: Number(o.price).toFixed(2),
                      priceCurrency: currency,
                      priceValidUntil,
                      availability: availabilityUrl,
                      itemCondition: conditionUrl,
                      url: o.url,
                      seller: { '@type': 'Organization', name: o.label }
                    }))
                  ]
                }
              : directOffer;

            return {
              '@type': 'ListItem',
              position: i + 1,
              item: {
                '@type': 'Product',
                name: p.title,
                description: p.description || ('Inspected ' + (p.condition || 'pre-owned') + ' item with original unedited photography and live stock.'),
                sku: p.id,
                url: itemUrl,
                image: p.image || undefined,
                offers: offersNode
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

  function applyLoadedState(loaded, isWarm) {
    state.store = loaded.store;
    state.products = loaded.products;

    if (!isWarm) applyInitialUrlParams();
    renderStoreText();
    applyMarketplaceLinks();
    buildFilters();
    renderFaq();
    renderRail();
    renderStage();
    if (!isWarm) setupStageParallax();
    injectJsonLd();
    render();
    if (!isWarm) openDeepLinkedItem();
  }

  async function init() {
    setupProductModal();
    setupCheckout();
    setupAccountControls();
    setupSearchAndSort();
    setupRailArrows();
    setupLoadMore();
    setupMobileShopBar();

    // Instant paint from recent local cache (eliminates blank loading wait on repeat visits)
    const cached = readCachedStore();
    if (cached && cached.rows.length) {
      state.store = cached.store;
      applyLoadedState({ store: cached.store, products: cached.rows.map(mapRow) }, false);
    }

    try {
      const loaded = await loadStore();
      if (!loaded) {
        if (!cached) {
          showMessage('Inventory is updating. Please check back shortly.');
          renderFaq();
        }
        return;
      }

      applyLoadedState(loaded, Boolean(cached && cached.rows.length));
      watchSession();

      if (window.AsaegSupport) {
        window.AsaegSupport.init(state.store.support, getClient, () => ({
          products: state.products,
          openProduct: (sku) => {
            const found = state.products.find((p) => p.id === sku);
            if (found) openProductDetail(found);
          }
        }));
      }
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
      if (window.AsaegPromos) window.AsaegPromos.init(state.store, getClient);
      document.addEventListener('asaeg:promo-change', () => {
        if ($('productModal').open && state.detailItem) openProductDetail(state.detailItem);
        if ($('checkout').open && state.selected) openCheckout(state.selected);
      });
    } catch {
      if (!cached) {
        showMessage('Inventory could not be loaded right now. Please refresh the page.');
        renderFaq();
      }
    }
  }

  function applyInitialUrlParams() {
    const params = new URLSearchParams(location.search);
    const q = params.get('q');
    const cond = params.get('condition');
    const plat = params.get('platform');
    if (q && $('q')) $('q').value = q;
    if (cond && state.products.some((p) => p.condition === cond)) state.condition = cond;
    if (plat && state.products.some((p) => p.platform === plat)) state.platform = plat;
  }

  function openDeepLinkedItem() {
    let sku = new URLSearchParams(location.search).get('item');
    if (!sku) {
      const m = location.pathname.match(/^\/item\/([^/?#]+)/i);
      if (m) sku = decodeURIComponent(m[1]);
    }
    if (!sku) return;
    const match = state.products.find((p) => p.id.toLowerCase() === sku.toLowerCase());
    if (match) openProductDetail(match);
  }

  function setupMobileShopBar() {
    const bar = $('mobileShopBar');
    if (!bar) return;
    let ticking = false;
    const sync = () => {
      ticking = false;
      const isNarrow = window.matchMedia('(max-width: 640px)').matches;
      const hasDialog = Boolean(document.querySelector('dialog[open]'));
      const supportOpen = Boolean(document.querySelector('.support-panel:not([hidden])'));
      const show = isNarrow && !hasDialog && !supportOpen && window.scrollY > 240;
      bar.classList.toggle('is-visible', show);
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(sync);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open', 'hidden'] });
    sync();
  }

  init();
})();
