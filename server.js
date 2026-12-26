const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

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
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/dashboard', 'dashboard.html'],
  ['/dashboard.html', 'dashboard.html'],
  ['/admin', 'admin.html'],
  ['/admin.html', 'admin.html'],
  ['/robots.txt', 'robots.txt'],
  ['/sitemap.xml', 'sitemap.xml']
]);

app.get('*', (req, res) => {
  const file = PUBLIC_FILES.get(req.path);
  if (file) {
    return res.sendFile(path.join(ROOT, file));
  }
  return res.sendFile(path.join(ROOT, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Asaeg-o Store running at http://${HOST}:${PORT}`);
});
