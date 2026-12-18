const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_DRIVE_PROXY_BYTES = 25 * 1024 * 1024;
const DRIVE_PROXY_TIMEOUT_MS = 25_000;
const HAS_WWW = fs.existsSync(path.join(__dirname, 'www', 'index.html'));
const PUBLIC_ROOT = fs.realpathSync(HAS_WWW ? path.join(__dirname, 'www') : __dirname);

// Strict allowlist of public web assets (prevents exposing .git, server.js, package.json, .env, or android/)
const ALLOWED_PUBLIC_FILES = new Set([
  'index.html',
  'styles.css',
  'app.js',
  'parsers.js',
  'matcher.js',
  'manifest.json',
  'sw.js',
  'icon-512.png',
  'icon.svg',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' blob: data:",
  "connect-src 'self' https://generativelanguage.googleapis.com https://docs.google.com https://drive.usercontent.google.com https://cdn.jsdelivr.net https://tessdata.projectnaptha.com blob: data:",
  "worker-src 'self' blob: https://cdn.jsdelivr.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
}

function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

function resolvePublicFile(rawUrl) {
  const pathPart = String(rawUrl || '/').split('?')[0];
  let decoded;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return { error: 400 };
  }
  if (decoded.includes('\0')) return { error: 400 };

  const relUrl = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const segments = relUrl.replace(/\\/g, '/').split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
    return { error: 403 };
  }
  if (!HAS_WWW && (segments.length !== 1 || !ALLOWED_PUBLIC_FILES.has(segments[0]))) {
    return { error: 403 };
  }

  const candidate = path.resolve(PUBLIC_ROOT, ...segments);
  const rel = path.relative(PUBLIC_ROOT, candidate);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return { error: 403 };
  }

  const ext = path.extname(candidate).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, ext)) {
    return { error: 403 };
  }

  return { candidate, ext };
}

function handleDriveProxy(req, res) {
  let parsed;
  try {
    parsed = new URL(req.url, 'http://localhost');
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const fileId = String(parsed.searchParams.get('id') || '').trim();
  if (!/^[a-zA-Z0-9_-]{10,120}$/.test(fileId)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid Google Drive file ID');
    return;
  }

  // Hardcoded destination host (zero SSRF surface, no redirects followed)
  const upstreamUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
  const upstreamReq = https.get(
    upstreamUrl,
    { timeout: DRIVE_PROXY_TIMEOUT_MS, headers: { 'User-Agent': 'GradeScan/2.0' } },
    (upRes) => {
      if (upRes.statusCode !== 200) {
        upRes.resume();
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Could not download public Google Drive file');
        return;
      }

      const chunks = [];
      let total = 0;
      let aborted = false;

      upRes.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_DRIVE_PROXY_BYTES) {
          aborted = true;
          upRes.destroy();
          if (!res.headersSent) {
            res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('File exceeds 25MB limit');
          }
          return;
        }
        chunks.push(chunk);
      });

      upRes.on('end', () => {
        if (aborted || res.headersSent) return;
        const body = Buffer.concat(chunks);
        const cd = String(upRes.headers['content-disposition'] || '');
        const fnMatch = cd.match(/filename\*?=(?:UTF-8''|"?)([^";\r\n"]+)/i);
        const safeName = fnMatch ? fnMatch[1].replace(/[\r\n"\\]/g, '').slice(0, 120) : '';
        const outHeaders = { 'Content-Type': 'application/octet-stream' };
        if (safeName) outHeaders['X-Drive-Filename'] = safeName;
        res.writeHead(200, outHeaders);
        res.end(req.method === 'HEAD' ? undefined : body);
      });

      upRes.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Upstream error');
        }
      });
    }
  );

  upstreamReq.on('timeout', () => {
    upstreamReq.destroy();
    if (!res.headersSent) {
      res.writeHead(504, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Upstream timeout');
    }
  });

  upstreamReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Upstream connection failed');
    }
  });
}

const server = http.createServer((req, res) => {
  setSecurityHeaders(res);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  if (String(req.url || '').startsWith('/api/drive?')) {
    handleDriveProxy(req, res);
    return;
  }

  const resolved = resolvePublicFile(req.url);
  if (resolved.error) {
    res.writeHead(resolved.error, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(resolved.error === 400 ? 'Bad Request' : 'Forbidden');
    return;
  }

  fs.realpath(resolved.candidate, (realErr, realTarget) => {
    if (realErr) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const relReal = path.relative(PUBLIC_ROOT, realTarget);
    if (!relReal || relReal === '..' || relReal.startsWith(`..${path.sep}`) || path.isAbsolute(relReal)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.readFile(realTarget, (readErr, content) => {
      if (readErr) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME_TYPES[resolved.ext] });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    });
  });
});

server.listen(PORT, HOST, () => {
  console.log('===============================================');
  console.log('  GradeScan Local Server (Hardened)');
  console.log(`  Local: http://${HOST}:${PORT}`);
  if (HOST === '0.0.0.0') {
    console.log(`  LAN:   http://${getLocalIp()}:${PORT}`);
  } else {
    console.log('  Tip:   Set HOST=0.0.0.0 to share on same Wi-Fi');
  }
  console.log('===============================================');
});
