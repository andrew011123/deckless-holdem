'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('./app.js');

/* Read KEY=value lines from .env if present. Real environment variables win. */
function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
loadEnv(path.join(__dirname, '..', '.env'));

/* TRUST_PROXY: a hop count such as 1 behind one proxy (Render, Fly), or true. Unset when clients connect directly. */
function trustProxy(v) {
  if (!v) return undefined;
  if (/^\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  return v;
}

const port = Number(process.env.PORT) || 3000;
const { server, close } = createApp({
  apiKey: process.env.ANTHROPIC_API_KEY,
  model: process.env.ANTHROPIC_MODEL,
  trustProxy: trustProxy(process.env.TRUST_PROXY)
});
server.listen(port, () => {
  console.log(`Deckless Hold'em on http://localhost:${port}`);
  console.log(process.env.ANTHROPIC_API_KEY ? 'Photo chip counting is on.' : 'Photo chip counting is off (no ANTHROPIC_API_KEY). Manual counting still works.');
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    setTimeout(() => process.exit(0), 3000).unref();
    close().then(() => process.exit(0));
  });
}
