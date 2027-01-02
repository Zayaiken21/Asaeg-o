const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const express = require('express');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;

// Read public Supabase project config from assets/js/config.js (anon/publishable key only)
const SUPABASE_CONFIG = (() => {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'config.js'), 'utf8');
    const urlMatch = src.match(/supabaseUrl:\s*'([^']+)'/);
    const keyMatch = src.match(/supabaseAnonKey:\s*'([^']+)'/);
    return {
      url: urlMatch ? urlMatch[1].replace(/\/+$/, '') : '',
      key: keyMatch ? keyMatch[1] : ''
    };
  } catch {
    return { url: '', key: '' };
  }
})();

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security & performance baseline headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Zero-dependency gzip compression middleware for text responses (~70-80% smaller payloads)
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|xml|manifest\+json)|image\/svg\+xml)/i;
app.use((req, res, next) => {
  const accept = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(accept) || req.method === 'HEAD') return next();
  const origWrite = res.write;
  const origEnd = res.end;
  const chunks = [];
  let decided = false;
  let useGzip = false;

  const decide = () => {
    if (decided) return;
    decided = true;
    if (res.headersSent || res.statusCode !== 200 || res.getHeader('Content-Encoding')) return;
    const ct = String(res.getHeader('Content-Type') || '');
    if (COMPRESSIBLE.test(ct)) useGzip = true;
  };

  res.write = function (chunk, encoding, cb) {
    decide();
    if (!useGzip) return origWrite.call(this, chunk, encoding, cb);
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    if (typeof cb === 'function') cb();
    return true;
  };
  res.end = function (chunk, encoding, cb) {
    decide();
    if (!useGzip) return origEnd.call(this, chunk, encoding, cb);
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    const buf = Buffer.concat(chunks);
    if (buf.length < 512) {
      res.setHeader('Vary', 'Accept-Encoding');
      return origEnd.call(this, buf, undefined, cb);
    }
    zlib.gzip(buf, { level: 6 }, (err, zipped) => {
      if (err || res.headersSent) return origEnd.call(this, buf, undefined, cb);
      res.removeHeader('Accept-Ranges');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(zipped.length));
      origEnd.call(this, zipped, undefined, cb);
    });
  };
  next();
});

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeXml(str) {
  return escapeHtml(str);
}

function safeHttpUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
  } catch {
    return '';
  }
}

function resolveOrigin(req) {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) {
    try {
      const u = new URL(configured);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
    } catch {}
  }
  const host = String(req.get('host') || '').trim();
  if (/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(host)) {
    const proto = req.protocol === 'https' ? 'https' : 'http';
    return `${proto}://${host}`;
  }
  return '';
}

// In-memory HTML template & catalog cache (protects Supabase at 100k+ concurrent visitors)
const INDEX_PATH = path.join(ROOT, 'index.html');
let indexHtmlCache = { mtimeMs: 0, html: '' };
function getIndexHtml() {
  try {
    const st = fs.statSync(INDEX_PATH);
    if (!indexHtmlCache.html || st.mtimeMs !== indexHtmlCache.mtimeMs) {
      indexHtmlCache = { mtimeMs: st.mtimeMs, html: fs.readFileSync(INDEX_PATH, 'utf8') };
    }
    return indexHtmlCache.html;
  } catch {
    return '';
  }
}

let catalogCache = { ts: 0, items: [] };
const CATALOG_TTL_MS = 2 * 60 * 1000;
let catalogInflight = null;

async function getCachedCatalog() {
  if (!SUPABASE_CONFIG.url || !SUPABASE_CONFIG.key) return [];
  if (catalogCache.items.length && (Date.now() - catalogCache.ts) < CATALOG_TTL_MS) {
    return catalogCache.items;
  }
  if (catalogInflight) return catalogInflight;
  catalogInflight = (async () => {
    try {
      const CHUNK = 500;
      const COLS = 'sku,title,price,quantity,condition,platform,description,image_url,updated_at';
      const all = [];
      for (let from = 0; from < 5000; from += CHUNK) {
        const url = `${SUPABASE_CONFIG.url}/rest/v1/products?select=${encodeURIComponent(COLS)}&published=eq.true&order=created_at.desc`;
        const resp = await fetch(url, {
          headers: {
            apikey: SUPABASE_CONFIG.key,
            Authorization: `Bearer ${SUPABASE_CONFIG.key}`,
            Range: `${from}-${from + CHUNK - 1}`
          }
        });
        if (!resp.ok) break;
        const batch = await resp.json();
        if (!Array.isArray(batch) || !batch.length) break;
        all.push(...batch);
        if (batch.length < CHUNK) break;
      }
      catalogCache = { ts: Date.now(), items: all };
      return all;
    } catch {
      return catalogCache.items;
    } finally {
      catalogInflight = null;
    }
  })();
  return catalogInflight;
}

function sendIndexHtml(req, res, seoItem) {
  const baseHtml = getIndexHtml();
  if (!baseHtml) return res.sendFile(INDEX_PATH);
  const origin = resolveOrigin(req);

  let html = baseHtml
    .replace(/id="canonicalLink" href="[^"]*"/, `id="canonicalLink" href="${escapeHtml(origin ? origin + '/' : '/')}"`)
    .replace(/id="ogUrl" content="[^"]*"/, `id="ogUrl" content="${escapeHtml(origin ? origin + '/' : '/')}"`)
    .replaceAll('content="https://zayaiken21.github.io/Asaeg-o/assets/images/', `content="${escapeHtml(origin)}/assets/images/`)
    .replaceAll('content="assets/images/', `content="${escapeHtml(origin)}/assets/images/`)
    .replaceAll('content="/assets/images/', `content="${escapeHtml(origin)}/assets/images/`);

  if (seoItem) {
    html = html.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  <base href="/">');
  }

  if (seoItem && origin) {
    const sku = String(seoItem.sku || '');
    const pageUrl = `${origin}/item/${encodeURIComponent(sku)}`;
    const priceNum = Number(seoItem.price) || 0;
    const priceText = priceNum > 0 ? `$${priceNum.toFixed(2)}` : '';
    const condText = seoItem.condition ? ` (${seoItem.condition})` : '';
    const title = `${seoItem.title || sku}${condText}${priceText ? ' – ' + priceText : ''} | Asaeg-o Store`;
    const descBase = String(seoItem.description || '').replace(/\s+/g, ' ').trim();
    const rawDesc = descBase || `Buy ${seoItem.title || sku}${condText} with real unedited condition photos and live stock. Direct Stripe/PayPal checkout or compare partner stores.`;
    const desc = rawDesc.length > 158 ? rawDesc.slice(0, 155).replace(/\s+\S*$/, '') + '…' : rawDesc;
    const imgUrl = safeHttpUrl(seoItem.image_url) || `${origin}/assets/images/og_share_banner_1798313153166.jpg`;

    const productLd = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: seoItem.title || sku,
      description: desc,
      sku,
      url: pageUrl,
      image: imgUrl,
      offers: {
        '@type': 'Offer',
        price: priceNum.toFixed(2),
        priceCurrency: 'USD',
        availability: Number(seoItem.quantity) > 0 ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
        itemCondition: seoItem.condition === 'New'
          ? 'https://schema.org/NewCondition'
          : (seoItem.condition === 'Refurbished' ? 'https://schema.org/RefurbishedCondition' : 'https://schema.org/UsedCondition'),
        url: pageUrl
      }
    };

    html = html
      .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeHtml(desc)}">`)
      .replace('<meta property="og:type" content="website">', '<meta property="og:type" content="product">')
      .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${escapeHtml(title)}">`)
      .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escapeHtml(desc)}">`)
      .replace(/<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${escapeHtml(imgUrl)}">`)
      .replace(/<meta name="twitter:title" content="[^"]*">/, `<meta name="twitter:title" content="${escapeHtml(title)}">`)
      .replace(/<meta name="twitter:description" content="[^"]*">/, `<meta name="twitter:description" content="${escapeHtml(desc)}">`)
      .replace(/<meta name="twitter:image" content="[^"]*">/, `<meta name="twitter:image" content="${escapeHtml(imgUrl)}">`)
      .replace(`id="canonicalLink" href="${escapeHtml(origin)}/"`, `id="canonicalLink" href="${escapeHtml(pageUrl)}"`)
      .replace(`id="ogUrl" content="${escapeHtml(origin)}/"`, `id="ogUrl" content="${escapeHtml(pageUrl)}"`)
      .replace('</head>', `  <meta property="product:price:amount" content="${escapeHtml(priceNum.toFixed(2))}">\n  <meta property="product:price:currency" content="USD">\n  <script type="application/ld+json">${JSON.stringify(productLd).replaceAll('<', '\\u003c')}</script>\n</head>`);
  }

  res.setHeader('Cache-Control', seoItem ? 'public, max-age=120, stale-while-revalidate=600' : 'public, max-age=60, stale-while-revalidate=300');
  res.type('html').send(html);
}

// Strong immutable caching for versioned static assets (?v=...) on successful file responses only
function setAssetCacheHeaders(res) {
  const req = res.req;
  if (req && req.query && req.query.v) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}

// Serve local Three.js ES modules (zero external CDN flakiness)
app.use('/vendor/three', express.static(path.join(ROOT, 'node_modules', 'three', 'build'), {
  dotfiles: 'ignore',
  fallthrough: false,
  maxAge: '7d'
}));
app.use('/vendor/three-addons', express.static(path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm'), {
  dotfiles: 'ignore',
  fallthrough: false,
  maxAge: '7d'
}));

// Serve only public assets directory (avoid exposing server.js, package.json, or supabase/)
app.use('/assets/images', express.static(path.join(ROOT, 'assets', 'images'), {
  dotfiles: 'ignore',
  fallthrough: false,
  maxAge: '7d'
}));
app.use('/assets', express.static(path.join(ROOT, 'assets'), {
  dotfiles: 'ignore',
  fallthrough: false,
  maxAge: '1h',
  setHeaders: setAssetCacheHeaders
}));

// PWA icons & manifest served at root for iOS/Android compliance
app.get('/manifest.webmanifest', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('application/manifest+json').sendFile(path.join(ROOT, 'manifest.webmanifest'));
});
app.get('/sw.js', (_req, res) => {
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(path.join(ROOT, 'sw.js'));
});
const ROOT_ICONS = new Map([
  ['/apple-touch-icon.png', ['assets/icons/apple-touch-icon.png', 'image/png']],
  ['/pwa-192x192.png', ['assets/icons/pwa-192x192.png', 'image/png']],
  ['/pwa-512x512.png', ['assets/icons/pwa-512x512.png', 'image/png']],
  ['/pwa-maskable-512x512.png', ['assets/icons/pwa-maskable-512x512.png', 'image/png']],
  ['/icon.svg', ['assets/icons/icon.svg', 'image/svg+xml']]
]);
for (const [route, [rel, mime]] of ROOT_ICONS) {
  app.get(route, (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.type(mime).sendFile(path.join(ROOT, rel));
  });
}

// High-converting SSR SEO product landing pages: /item/:sku
app.get('/item/:sku', async (req, res) => {
  const skuParam = String(req.params.sku || '').trim().toLowerCase();
  if (!skuParam) return sendIndexHtml(req, res, null);
  const items = await getCachedCatalog();
  const match = items.find((p) => String(p.sku || '').toLowerCase() === skuParam) || null;
  return sendIndexHtml(req, res, match);
});

// Clean SEO pages served directly with HTTP 200 (zero .html in URLs)
const CLEAN_PAGES = new Map([
  ['/faq', 'faq/index.html'],
  ['/faq/', 'faq/index.html'],
  ['/policies', 'policies/index.html'],
  ['/policies/', 'policies/index.html'],
  ['/track-order', 'track-order/index.html'],
  ['/track-order/', 'track-order/index.html']
]);

// Permanent redirects from legacy .html / alias URLs to clean SEO URLs
const LEGACY_REDIRECTS = new Map([
  ['/faq.html', '/faq/'],
  ['/help', '/faq/'],
  ['/support', '/faq/'],
  ['/policies.html', '/policies/'],
  ['/policy', '/policies/'],
  ['/returns', '/policies/#policy-returns'],
  ['/return-policy', '/policies/#policy-returns'],
  ['/shipping', '/policies/#policy-shipping'],
  ['/privacy', '/policies/#policy-privacy'],
  ['/terms', '/policies/#policy-terms'],
  ['/track', '/track-order/'],
  ['/tracking', '/track-order/'],
  ['/track-order.html', '/track-order/'],
  ['/orders', '/track-order/']
]);

// Explicit public files
const PUBLIC_FILES = new Map([
  ['/dashboard', 'dashboard.html'],
  ['/dashboard.html', 'dashboard.html'],
  ['/admin', 'admin.html'],
  ['/admin.html', 'admin.html'],
  ['/llms.txt', 'llms.txt']
]);

app.get('/robots.txt', (req, res) => {
  const origin = resolveOrigin(req) || 'https://zayaiken21.github.io/Asaeg-o';
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('text/plain').send(
    [
      'User-agent: *',
      'Allow: /',
      'Allow: /faq/',
      'Allow: /policies/',
      'Allow: /track-order/',
      'Allow: /item/',
      'Allow: /assets/images/',
      'Disallow: /admin.html',
      'Disallow: /dashboard.html',
      `Sitemap: ${origin}/sitemap.xml`,
      ''
    ].join('\n')
  );
});

app.get('/sitemap.xml', async (req, res) => {
  const origin = resolveOrigin(req) || 'https://zayaiken21.github.io/Asaeg-o';
  const lastmod = new Date().toISOString().slice(0, 10);
  const items = await getCachedCatalog();
  const itemEntries = items.slice(0, 5000).map((p) => {
    const sku = encodeURIComponent(String(p.sku || ''));
    if (!sku) return '';
    const itemMod = p.updated_at ? String(p.updated_at).slice(0, 10) : lastmod;
    const imgUrl = safeHttpUrl(p.image_url);
    const imgBlock = imgUrl
      ? `\n    <image:image>\n      <image:loc>${escapeXml(imgUrl)}</image:loc>\n      <image:title>${escapeXml(p.title || p.sku)}</image:title>\n    </image:image>`
      : '';
    return `  <url>\n    <loc>${escapeXml(origin)}/item/${escapeXml(sku)}</loc>\n    <lastmod>${escapeXml(itemMod)}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>${imgBlock}\n  </url>`;
  }).filter(Boolean).join('\n');

  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n` +
    `        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n` +
    `  <url>\n` +
    `    <loc>${escapeXml(origin)}/</loc>\n` +
    `    <lastmod>${escapeXml(lastmod)}</lastmod>\n` +
    `    <changefreq>daily</changefreq>\n` +
    `    <priority>1.0</priority>\n` +
    `    <image:image>\n` +
    `      <image:loc>${escapeXml(origin)}/assets/images/og_share_banner_1798313153166.jpg</image:loc>\n` +
    `      <image:title>Asaeg-o Store – Verified New and Pre-Owned Deals</image:title>\n` +
    `    </image:image>\n` +
    `    <image:image>\n` +
    `      <image:loc>${escapeXml(origin)}/assets/images/inspection_quality_studio_1798313153516.jpg</image:loc>\n` +
    `      <image:title>Asaeg-o Store Condition Inspection &amp; Grading</image:title>\n` +
    `    </image:image>\n` +
    `  </url>\n` +
    `  <url>\n    <loc>${escapeXml(origin)}/faq/</loc>\n    <lastmod>${escapeXml(lastmod)}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.9</priority>\n  </url>\n` +
    `  <url>\n    <loc>${escapeXml(origin)}/policies/</loc>\n    <lastmod>${escapeXml(lastmod)}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.8</priority>\n  </url>\n` +
    `  <url>\n    <loc>${escapeXml(origin)}/track-order/</loc>\n    <lastmod>${escapeXml(lastmod)}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.8</priority>\n  </url>\n` +
    (itemEntries ? itemEntries + '\n' : '') +
    `</urlset>\n`
  );
});

app.get('*', (req, res) => {
  if (req.path === '/' || req.path === '/index.html') {
    return sendIndexHtml(req, res, null);
  }
  const lowerPath = req.path.toLowerCase();
  const redirectTarget = LEGACY_REDIRECTS.get(lowerPath);
  if (redirectTarget) {
    return res.redirect(301, redirectTarget);
  }
  const cleanFile = CLEAN_PAGES.get(lowerPath);
  if (cleanFile) {
    if (!req.path.endsWith('/')) {
      return res.redirect(301, req.path + '/' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));
    }
    const origin = resolveOrigin(req);
    const full = path.join(ROOT, cleanFile);
    if (origin && fs.existsSync(full)) {
      const pageUrl = `${origin}${req.path}`;
      const raw = fs.readFileSync(full, 'utf8')
        .replace(/id="canonicalLink" href="[^"]*"/, `id="canonicalLink" href="${escapeHtml(pageUrl)}"`)
        .replace(/id="ogUrl" content="[^"]*"/, `id="ogUrl" content="${escapeHtml(pageUrl)}"`)
        .replaceAll('https://zayaiken21.github.io/Asaeg-o/assets/images/', `${origin}/assets/images/`);
      res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=600');
      return res.type('html').send(raw);
    }
    return res.sendFile(full);
  }
  const file = PUBLIC_FILES.get(lowerPath);
  if (file) {
    return res.sendFile(path.join(ROOT, file));
  }
  // True HTTP 404 with branded recovery page (prevents soft-404 SEO penalties)
  return res.status(404).sendFile(path.join(ROOT, '404.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Asaeg-o Store running at http://${HOST}:${PORT}`);
});
