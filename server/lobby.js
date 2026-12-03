'use strict';
/* Live tables over WebSockets. The server is the dealer: it holds the deck and every hole card,
   and each connection is sent only what its role may see. */
const crypto = require('node:crypto');
const E = require('../shared/engine.js');
const Table = require('../shared/table.js');

const HOST_CMDS = new Set(['deal', 'act', 'addSeat', 'remove', 'away', 'rebuy', 'setStack', 'show', 'lvlUp', 'lvlDown', 'pause', 'optRebuy', 'optLock', 'end']);
const PLAYER_CMDS = new Set(['act', 'show', 'rebuy']);
const newToken = () => crypto.randomBytes(16).toString('hex');
function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

class Lobby {
  constructor(opts = {}) {
    this.randInt = opts.randInt || (n => crypto.randomInt(n));
    this.now = opts.now || (() => Date.now());
    this.idleMs = opts.idleMs ?? 6 * 3600 * 1000;
    this.maxTables = opts.maxTables ?? 1000;
    this.tables = new Map();
  }

  /* ---------- wiring ---------- */
  handle(ws) {
    ws.ctx = null;
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m;
      try { m = JSON.parse(String(data)); } catch (e) { return this.error(ws, 'Bad message'); }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      try { this.onMessage(ws, m); } catch (e) { console.error(e); this.error(ws, 'Something went wrong on the server'); }
    });
    ws.on('close', () => this.detach(ws));
  }
  send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
  error(ws, msg, extra) { this.send(ws, Object.assign({ t: 'error', msg }, extra || {})); }

  onMessage(ws, m) {
    switch (m.t) {
      case 'host': return this.host(ws, m);
      case 'rehost': return this.rehost(ws, m);
      case 'join': return this.join(ws, m);
      case 'cmd': return this.command(ws, m);
      case 'leave': this.detach(ws); return this.send(ws, { t: 'left' });
      case 'ping': return this.send(ws, { t: 'pong' });
      default: return this.error(ws, 'Unknown message');
    }
  }

  /* ---------- tables ---------- */
  create(cfg) {
    let code;
    do { code = Table.newCode(this.randInt); } while (this.tables.has(code));
    const T = { code, G: E.newGame(cfg), hostToken: newToken(), hosts: new Set(), seats: new Map(), touched: this.now() };
    this.tables.set(code, T);
    return T;
  }
  host(ws, m) {
    const r = Table.cleanConfig(m.cfg);
    if (r.error) return this.error(ws, r.error, { during: 'host' });
    if (this.tables.size >= this.maxTables) { this.sweep(); if (this.tables.size >= this.maxTables) return this.error(ws, 'The server is full. Try again later.', { during: 'host' }); }
    this.detach(ws);
    const T = this.create(r.cfg);
    ws.ctx = { T, role: 'host' };
    T.hosts.add(ws);
    this.send(ws, { t: 'hosted', code: T.code, token: T.hostToken });
    this.publish(T);
  }
  rehost(ws, m) {
    const T = this.tables.get(Table.cleanCode(m.code));
    if (!T || !sameToken(m.token, T.hostToken)) return this.error(ws, 'That table has ended.', { during: 'rehost', code: 'not_found' });
    this.detach(ws);
    ws.ctx = { T, role: 'host' };
    T.hosts.add(ws);
    this.send(ws, { t: 'hosted', code: T.code, token: T.hostToken });
    this.publish(T);
  }
  join(ws, m) {
    const code = Table.cleanCode(m.code);
    const T = this.tables.get(code);
    const fail = (msg, why) => this.error(ws, msg, { during: 'join', code: why });
    if (!T) return fail(`There's no table with the code ${code || '????'}. Check it with the host.`, 'not_found');
    const G = T.G;
    let id = null;
    if (typeof m.token === 'string') for (const [sid, rec] of T.seats) if (sameToken(m.token, rec.token)) id = sid;
    if (id != null && !G.seats.some(s => s.id === id)) { T.seats.delete(id); id = null; }
    if (id == null) {
      const name = Table.cleanName(m.name);
      if (!name) return fail('Pick a name for the table.', 'bad_name');
      if (G.seats.some(s => s.name.toLowerCase() === name.toLowerCase())) return fail(`Someone named ${name} is already at this table. Pick another name.`, 'name_taken');
      if (G.locked) return fail('This table is locked. Ask the host to unlock it.', 'locked');
      const s = E.addSeat(G, name, { remote: true });
      if (!s) return fail('This table is full. Ask the host to make room.', 'full');
      id = s.id;
      T.seats.set(id, { token: newToken(), socks: new Set() });
    }
    this.detach(ws);
    const rec = T.seats.get(id);
    rec.socks.add(ws);
    ws.ctx = { T, role: 'player', seatId: id };
    const seat = G.seats.find(s => s.id === id);
    this.send(ws, { t: 'joined', code: T.code, seatId: id, name: seat.name, token: rec.token });
    T.touched = this.now();
    this.publish(T);
  }
  command(ws, m) {
    const ctx = ws.ctx;
    if (!ctx) return this.error(ws, 'You are not at a table.');
    const T = ctx.T, G = T.G;
    const c = { c: String(m.c || ''), seat: m.seat, type: m.type, amount: m.amount, name: m.name, on: m.on };
    if (ctx.role === 'player') {
      if (!PLAYER_CMDS.has(c.c)) return this.error(ws, 'Only the host can do that.', { cmd: c.c });
      c.seat = ctx.seatId;
      if (c.c === 'act' && m.turn != null && Number(m.turn) !== G.turn) return this.error(ws, 'The table moved on before that arrived.', { cmd: c.c, stale: true });
    } else {
      if (!HOST_CMDS.has(c.c)) return this.error(ws, 'Unknown command.', { cmd: c.c });
      if (c.c === 'end') return this.end(T);
      const s = c.seat != null ? G.seats.find(x => x.id === Number(c.seat)) : null;
      if (c.c === 'show' && s && s.remote) return this.error(ws, 'Only that player can show their cards.', { cmd: c.c });
      if (c.c === 'addSeat') c.remote = false;
    }
    const err = Table.command(G, c, { randInt: this.randInt, now: this.now() });
    if (err) return this.error(ws, err, { cmd: c.c });
    for (const [id, rec] of T.seats) {
      if (G.seats.some(s => s.id === id)) continue;
      for (const sock of rec.socks) { this.send(sock, { t: 'removed' }); sock.ctx = null; }
      T.seats.delete(id);
    }
    T.touched = this.now();
    this.publish(T);
  }
  end(T) {
    for (const ws of this.sockets(T)) { this.send(ws, { t: 'ended' }); ws.ctx = null; }
    this.tables.delete(T.code);
  }
  detach(ws) {
    const ctx = ws.ctx;
    if (!ctx) return;
    ws.ctx = null;
    const T = ctx.T;
    if (ctx.role === 'host') T.hosts.delete(ws);
    else { const rec = T.seats.get(ctx.seatId); if (rec) rec.socks.delete(ws); }
    T.touched = this.now();
    if (this.tables.get(T.code) === T) this.publish(T);
  }
  *sockets(T) {
    yield* T.hosts;
    for (const rec of T.seats.values()) yield* rec.socks;
  }
  /* Forget tables nobody has been connected to for a while. */
  sweep() {
    const now = this.now();
    for (const T of [...this.tables.values()]) {
      const empty = T.hosts.size === 0 && [...T.seats.values()].every(r => r.socks.size === 0);
      if (empty && now - T.touched > this.idleMs) this.tables.delete(T.code);
    }
  }

  /* ---------- what each connection sees ---------- */
  online(T) { return [...T.seats].filter(([, r]) => r.socks.size > 0).map(([id]) => id); }
  /* The host device gets the game without the deck, and without any phone player's cards until they are shown.
     Seats played on the host device itself keep their cards, since those players use that screen. */
  hostCopy(T) {
    const g = JSON.parse(JSON.stringify(T.G));
    g.deck = [];
    for (const s of g.seats) if (s.remote && !s.shown) s.cards = [];
    if (g.result) g.result.hands = {};
    return g;
  }
  mine(T, id) {
    const s = T.G.seats.find(x => x.id === id);
    if (!s) return null;
    return { id, cards: s.inHand && s.cards.length === 2 ? s.cards.slice() : [] };
  }
  publish(T) {
    const G = T.G;
    const base = { t: 'state', code: T.code, now: this.now(), on: this.online(T) };
    if (T.hosts.size) {
      const msg = JSON.stringify(Object.assign({ role: 'host', g: this.hostCopy(T) }, base));
      for (const ws of T.hosts) if (ws.readyState === 1) ws.send(msg);
    }
    const v = E.publicView(G, { mx: G.cfg.maxSeats, lk: G.locked ? 1 : 0 });
    for (const [id, rec] of T.seats) {
      if (!rec.socks.size) continue;
      const msg = JSON.stringify(Object.assign({ role: 'player', v, me: this.mine(T, id) }, base));
      for (const ws of rec.socks) if (ws.readyState === 1) ws.send(msg);
    }
  }
}

module.exports = { Lobby, HOST_CMDS, PLAYER_CMDS };
