/**
 * Production host for Render: static `dist` + live WRD PDF extraction.
 * Vite preview is not used here — that host currently returns x-render-routing: no-server.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';
import { WRD_API_PATH, serveWrdApi } from './wrd-extract.mjs';

const DIST = path.join(process.cwd(), 'dist');
const PORT = Number(process.env.PORT || 10000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.kml': 'application/vnd.google-earth.kml+xml',
  '.txt': 'text/plain; charset=utf-8'
};

function send(res, code, body, headers = {}) {
  res.writeHead(code, headers);
  res.end(body);
}

/** Same prefixes as the Vite dev proxy, so live data works the same way on the hosted site. */
const UPSTREAMS = {
  '/jalnetra': 'jalnetra-software-production.up.railway.app',
  '/naditwin': 'naditwin-production.up.railway.app'
};

function proxy(req, res, host, pathAndQuery) {
  const headers = { ...req.headers, host };
  delete headers.origin;
  delete headers.referer;
  delete headers.cookie;
  delete headers.authorization;
  const fail = () => {
    if (res.headersSent) res.destroy();
    else send(res, 502, 'Upstream unavailable', { 'Content-Type': 'text/plain' });
  };
  const upstream = https.request({ host, path: pathAndQuery, method: req.method, headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.on('error', fail);
    up.pipe(res);
  });
  upstream.setTimeout(15 * 60 * 1000, () => upstream.destroy(new Error('timeout')));
  upstream.on('error', fail);
  req.pipe(upstream);
}

function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent((urlPath.split('?')[0] || '/'));
  const rel = decoded.replace(/^\/+/, '');
  const full = path.normalize(path.join(root, rel || 'index.html'));
  if (!full.startsWith(root)) return null;
  return full;
}

/** Text assets shrink several-fold; images, video and models are sent as they are. */
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.kml', '.txt', '.wasm']);

function serveFile(res, file) {
  const ext = path.extname(file).toLowerCase();
  const ctype = MIME[ext] || 'application/octet-stream';
  const stream = fs.createReadStream(file);
  const gzip = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(res.req.headers['accept-encoding'] ?? '');
  res.writeHead(200, {
    'Content-Type': ctype,
    'Cache-Control': ext === '.html' || ext === '.json' ? 'no-store' : 'public, max-age=3600',
    Vary: 'Accept-Encoding',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {})
  });
  stream.on('error', () => res.destroy());
  if (gzip) stream.pipe(zlib.createGzip()).pipe(res);
  else stream.pipe(res);
}

const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  const pathname = url.split('?')[0];

  if (pathname === WRD_API_PATH) {
    void serveWrdApi(req, res);
    return;
  }

  const prefix = Object.keys(UPSTREAMS).find((p) => pathname.startsWith(`${p}/`));
  if (prefix) {
    proxy(req, res, UPSTREAMS[prefix], url.slice(prefix.length));
    return;
  }

  let file = safeJoin(DIST, pathname);
  if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    file = path.join(file, 'index.html');
  }
  if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
    serveFile(res, file);
    return;
  }

  const index = path.join(DIST, 'index.html');
  if (fs.existsSync(index)) {
    serveFile(res, index);
    return;
  }
  send(res, 404, 'Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[wrd-host] listening on ${PORT}`);
});
