/**
 * Production host for Render: static `dist` + live WRD PDF extraction.
 * Vite preview is not used here — that host currently returns x-render-routing: no-server.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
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

function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent((urlPath.split('?')[0] || '/'));
  const rel = decoded.replace(/^\/+/, '');
  const full = path.normalize(path.join(root, rel || 'index.html'));
  if (!full.startsWith(root)) return null;
  return full;
}

function serveFile(res, file) {
  const ext = path.extname(file).toLowerCase();
  const ctype = MIME[ext] || 'application/octet-stream';
  const stream = fs.createReadStream(file);
  res.writeHead(200, {
    'Content-Type': ctype,
    'Cache-Control': ext === '.html' || ext === '.json' ? 'no-store' : 'public, max-age=3600'
  });
  stream.on('error', () => send(res, 404, 'Not found'));
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  const pathname = url.split('?')[0];

  if (pathname === WRD_API_PATH) {
    void serveWrdApi(req, res);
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
