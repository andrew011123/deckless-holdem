'use strict';
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { Lobby } = require('./lobby.js');
const { countChips, DEFAULT_MODEL } = require('./chipcount.js');

const ROOT = path.join(__dirname, '..');

/* A small fixed-window limiter, per client address, so a public server can't spend the API key freely. */
function rateLimit({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return (req, res, next) => {
    const k = req.ip || 'unknown';
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    if (n > max) return res.status(429).json({ code: 'rate_limited', error: 'Too many photos at once. Wait a minute, then retry.' });
    next();
  };
}

/* Build the HTTP + WebSocket server. Options are injectable for tests. */
function createApp(opts = {}) {
  const apiKey = opts.apiKey || '';
  const model = opts.model || DEFAULT_MODEL;
  const app = express();
  app.disable('x-powered-by');
  if (opts.trustProxy) app.set('trust proxy', opts.trustProxy);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'DENY');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.get('/api/config', (req, res) => res.json({ chipCount: !!apiKey }));
  app.post('/api/count-chips',
    rateLimit({ windowMs: 60000, max: opts.countsPerMinute ?? 12 }),
    express.json({ limit: '12mb' }),
    async (req, res) => {
      const r = await countChips(req.body, { apiKey, model, fetch: opts.fetch });
      res.status(r.status).json(r.body);
    });

  app.use('/shared', express.static(path.join(ROOT, 'shared')));
  for (const [route, entry] of [['big-shoulders-display', 'latin-800'], ['instrument-sans', 'latin-400']]) {
    const dir = path.dirname(require.resolve(`@fontsource/${route}/${entry}`));
    app.use(`/fonts/${route}/files`, express.static(path.join(dir, 'files'), { maxAge: '30d', immutable: true }));
  }
  app.use(express.static(path.join(ROOT, 'public')));
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ code: 'too_big', error: 'That photo is too large.' });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ code: 'bad_request', error: 'The request was not valid JSON.' });
    console.error(err);
    res.status(500).json({ code: 'server', error: 'Something went wrong on the server.' });
  });

  const server = http.createServer(app);
  const lobby = new Lobby({ randInt: opts.randInt, now: opts.now, idleMs: opts.idleMs });
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });
  wss.on('connection', ws => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    lobby.handle(ws);
  });
  /* Drop connections that stopped answering, and tidy idle tables. */
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
    lobby.sweep();
  }, opts.heartbeatMs || 30000);
  beat.unref();
  server.on('close', () => clearInterval(beat));

  function close() {
    return new Promise(resolve => {
      clearInterval(beat);
      for (const ws of wss.clients) ws.terminate();
      wss.close(() => server.close(() => resolve()));
    });
  }
  return { app, server, wss, lobby, close };
}

module.exports = { createApp };
