const fs = require('fs');
const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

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

function sendIndexHtml(req, res) {
  const filePath = path.join(ROOT, 'index.html');
  const origin = resolveOrigin(req);
  if (!origin) return res.sendFile(filePath);
  fs.readFile(filePath, 'utf8', (err, html) => {
    if (err) return res.sendFile(filePath);
    const updated = html
      .replace('id="canonicalLink" href="/"', `id="canonicalLink" href="${origin}/"`)
      .replace('id="ogUrl" content="/"', `id="ogUrl" content="${origin}/"`)
      .replaceAll('content="/assets/images/', `content="${origin}/assets/images/`);
    res.type('html').send(updated);
  });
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
  maxAge: '1h'
}));

// Explicit public files
const PUBLIC_FILES = new Map([
  ['/dashboard', 'dashboard.html'],
  ['/dashboard.html', 'dashboard.html'],
  ['/admin', 'admin.html'],
  ['/admin.html', 'admin.html'],
  ['/llms.txt', 'llms.txt']
]);

app.get('/robots.txt', (req, res) => {
  const origin = resolveOrigin(req);
  const sitemapLine = origin ? `Sitemap: ${origin}/sitemap.xml` : 'Sitemap: /sitemap.xml';
  res.type('text/plain').send(
    [
      'User-agent: *',
      'Allow: /',
      'Allow: /assets/images/',
      'Disallow: /admin.html',
      'Disallow: /dashboard.html',
      sitemapLine,
      ''
    ].join('\n')
  );
});

app.get('/sitemap.xml', (req, res) => {
  const origin = resolveOrigin(req) || 'https://zayaiken21.github.io/asaeg-o';
  const lastmod = new Date().toISOString().slice(0, 10);
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n` +
    `        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n` +
    `  <url>\n` +
    `    <loc>${origin}/</loc>\n` +
    `    <lastmod>${lastmod}</lastmod>\n` +
    `    <changefreq>daily</changefreq>\n` +
    `    <priority>1.0</priority>\n` +
    `    <image:image>\n` +
    `      <image:loc>${origin}/assets/images/og_share_banner_1798313153166.jpg</image:loc>\n` +
    `      <image:title>Asaeg-o Store – Verified New and Pre-Owned Deals</image:title>\n` +
    `    </image:image>\n` +
    `    <image:image>\n` +
    `      <image:loc>${origin}/assets/images/inspection_quality_studio_1798313153516.jpg</image:loc>\n` +
    `      <image:title>Asaeg-o Store Condition Inspection &amp; Grading</image:title>\n` +
    `    </image:image>\n` +
    `  </url>\n` +
    `</urlset>\n`
  );
});

app.get('*', (req, res) => {
  if (req.path === '/' || req.path === '/index.html') {
    return sendIndexHtml(req, res);
  }
  const file = PUBLIC_FILES.get(req.path);
  if (file) {
    return res.sendFile(path.join(ROOT, file));
  }
  return sendIndexHtml(req, res);
});

app.listen(PORT, HOST, () => {
  console.log(`Asaeg-o Store running at http://${HOST}:${PORT}`);
});
