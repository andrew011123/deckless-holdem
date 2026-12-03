/* Table commands on top of the engine. The server runs these for online tables and the browser runs them for pass-and-play,
   so both follow the same rules. Pure apart from the injected random source and clock. */
const Table = (() => {
  'use strict';
  const E = typeof Engine !== 'undefined' ? Engine : require('./engine.js');
  const CODE_CH = 'BCDFGHJKLMNPQRSTVWXZ';
  const LEVEL_CHOICES = [0, 10, 15, 20, 30];

  /* Names: no control or invisible formatting characters, single spaces, at most 12 characters. */
  const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁯﻿]/g, '').replace(/\s+/g, ' ').trim().slice(0, 12);
  const cleanCode = s => String(s ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

  /* Uniform integer in [0, n) from the platform CSPRNG, by rejection sampling. */
  function randInt(n) {
    const lim = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    let x;
    do { globalThis.crypto.getRandomValues(buf); x = buf[0]; } while (x >= lim);
    return x % n;
  }
  const newCode = (rnd = randInt) => Array.from({ length: 4 }, () => CODE_CH[rnd(CODE_CH.length)]).join('');

  /* Validate a table setup. Returns { cfg } or { error }. */
  function cleanConfig(c) {
    c = c && typeof c === 'object' ? c : {};
    const n = (x, d) => (Number.isFinite(Number(x)) ? Math.floor(Number(x)) : d);
    const cfg = {
      stack: n(c.stack, 1000), sb: n(c.sb, 5), bb: n(c.bb, 10),
      levelMin: LEVEL_CHOICES.includes(n(c.levelMin, 0)) ? n(c.levelMin, 0) : 0,
      maxSeats: Math.max(2, Math.min(10, n(c.maxSeats, 9))), rebuy: c.rebuy !== false
    };
    if (cfg.stack < 1 || cfg.stack > 1e9) return { error: 'Starting stack must be between 1 and 1,000,000,000.' };
    if (cfg.bb < 1 || cfg.sb < 1) return { error: 'Blinds must be at least 1.' };
    if (cfg.sb > cfg.bb) return { error: 'The small blind can\'t be bigger than the big blind.' };
    if (cfg.bb > cfg.stack) return { error: 'The big blind is bigger than the starting stack.' };
    return { cfg };
  }

  /* Blind level from the clock: elapsed whole levels plus manual adjustments. */
  function clockLevel(G, now) {
    const adj = Math.floor(Number(G.adj) || 0);
    const c = G.clock;
    if (!G.cfg.levelMin || !c || !c.start) return { level: Math.max(0, adj), left: 0 };
    const t = c.pausedAt || now;
    const ms = G.cfg.levelMin * 60000;
    const el = Math.max(0, t - c.start);
    return { level: Math.max(0, Math.floor(el / ms) + adj), left: ms - (el % ms) };
  }

  const seatIndex = (G, id) => G.seats.findIndex(s => s.id === Number(id));

  /* Apply one command. Returns an error message, or null when it worked.
     Who may send which command is the caller's business (the server checks roles). */
  function command(G, c, ctx) {
    ctx = ctx || {};
    const now = ctx.now ?? Date.now();
    if (!c || typeof c !== 'object') return 'Unknown command';
    const i = c.seat != null ? seatIndex(G, c.seat) : -1;
    const noSeat = i < 0 ? 'No such seat' : null;
    switch (c.c) {
      case 'deal': {
        const hadClock = !!G.clock;
        if (G.cfg.levelMin && !G.clock) G.clock = { start: now, pausedAt: 0 };
        const prevLevel = G.level;
        G.level = clockLevel(G, now).level;
        const err = E.startHand(G, E.shuffledDeck(ctx.randInt || randInt));
        if (err) { if (!hadClock) delete G.clock; G.level = prevLevel; }
        return err;
      }
      case 'act': return noSeat || E.act(G, i, { type: String(c.type), amount: Number(c.amount) });
      case 'addSeat': {
        const name = cleanName(c.name);
        if (!name) return 'Pick a name';
        if (G.seats.some(s => s.name.toLowerCase() === name.toLowerCase())) return `${name} is already seated`;
        return E.addSeat(G, name, { remote: !!c.remote }) ? null : 'The table is full';
      }
      case 'remove': return noSeat || E.removeSeat(G, i);
      case 'away': if (noSeat) return noSeat; G.seats[i].away = !G.seats[i].away; return null;
      case 'rebuy': return noSeat || E.rebuy(G, i);
      case 'setStack': return noSeat || E.setStack(G, i, c.amount);
      case 'show': return noSeat || E.reveal(G, i);
      case 'lvlUp': G.adj = Math.floor(Number(G.adj) || 0) + 1; return null;
      case 'lvlDown':
        if (clockLevel(G, now).level <= 0) return 'Blinds are already at the first level';
        G.adj = Math.floor(Number(G.adj) || 0) - 1; return null;
      case 'pause': {
        const k = G.clock;
        if (!k) return 'The blind clock starts with the first deal';
        if (k.pausedAt) { k.start += now - k.pausedAt; k.pausedAt = 0; } else k.pausedAt = now;
        return null;
      }
      case 'optRebuy': G.cfg.rebuy = !!c.on; return null;
      case 'optLock': G.locked = !!c.on; return null;
      default: return 'Unknown command';
    }
  }

  return { CODE_CH, cleanName, cleanCode, randInt, newCode, cleanConfig, clockLevel, seatIndex, command };
})();
if (typeof module !== 'undefined') module.exports = Table;
