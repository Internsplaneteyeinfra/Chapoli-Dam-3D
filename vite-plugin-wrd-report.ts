import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { WRD_API_PATH, serveWrdApi } from './scripts/wrd-extract.mjs';

function nadiTwinProxy(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const url = req.url ?? '';
  if (!url.startsWith('/naditwin/')) {
    next();
    return;
  }
  const dest = `https://naditwin-production.up.railway.app${url.slice('/naditwin'.length)}`;
  const up = https.get(
    dest,
    { headers: { 'User-Agent': 'PimpalgaonJogaDigitalTwin/1.0' } },
    (incoming) => {
      res.statusCode = incoming.statusCode ?? 502;
      const ctype = incoming.headers['content-type'];
      if (ctype) res.setHeader('Content-Type', ctype);
      incoming.pipe(res);
      incoming.on('error', () => res.destroy());
    }
  );
  up.on('error', () => {
    // Upstream can drop after the body has started streaming; headers are then already sent.
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end('{"ok":false}');
  });
  up.setTimeout(25000, () => {
    up.destroy();
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.statusCode = 504;
    res.end('{"ok":false}');
  });
}

function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const path = (req.url ?? '').split('?')[0];
  if (path !== WRD_API_PATH) {
    next();
    return;
  }
  void serveWrdApi(req, res);
}

function attachWrd(server: { middlewares: { use: (fn: typeof middleware) => void } }) {
  server.middlewares.use(nadiTwinProxy);
  server.middlewares.use(middleware);
}

export function wrdDailyReportPlugin(): Plugin {
  return {
    name: 'wrd-daily-report',
    configureServer(server) {
      attachWrd(server);
    },
    configurePreviewServer(server) {
      attachWrd(server);
      return () => attachWrd(server);
    }
  };
}
