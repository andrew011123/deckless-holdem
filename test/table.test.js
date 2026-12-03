const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../shared/engine.js');
const T = require('../shared/table.js');

const seat = (G, name) => G.seats.find(s => s.name === name).id;

test('table setup is validated and defaulted', () => {
  assert.deepEqual(T.cleanConfig({}).cfg, { stack: 1000, sb: 5, bb: 10, levelMin: 0, maxSeats: 9, rebuy: true });
  assert.equal(T.cleanConfig({ stack: 2000, sb: 10, bb: 20, levelMin: 15, maxSeats: 40, rebuy: false }).cfg.maxSeats, 10);
  assert.equal(T.cleanConfig({ levelMin: 7 }).cfg.levelMin, 0, 'only the offered level lengths');
  assert.match(T.cleanConfig({ sb: 20, bb: 10 }).error, /small blind/);
  assert.match(T.cleanConfig({ stack: 50, bb: 100, sb: 50 }).error, /bigger than the starting stack/);
  assert.match(T.cleanConfig({ stack: 0 }).error, /Starting stack/);
  assert.match(T.cleanConfig({ sb: 0 }).error, /at least 1/);
});

test('names and codes are cleaned', () => {
  assert.equal(T.cleanName('  Ana​ \n  Banana-Split  '), 'Ana Banana-S');
  assert.equal(T.cleanCode('ab-c1d9e'), 'ABCD');
  const code = T.newCode();
  assert.match(code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
});

test('commands run a hand by seat id and refuse bad input', () => {
  const G = E.newGame({ stack: 1000, sb: 5, bb: 10 });
  assert.equal(T.command(G, { c: 'addSeat', name: 'Ana' }), null);
  assert.equal(T.command(G, { c: 'addSeat', name: 'ana' }), 'ana is already seated');
  assert.equal(T.command(G, { c: 'addSeat', name: '   ' }), 'Pick a name');
  assert.equal(T.command(G, { c: 'deal' }), 'Need at least two players with chips');
  assert.equal(T.command(G, { c: 'addSeat', name: 'Ben' }), null);
  assert.equal(T.command(G, { c: 'deal' }, { randInt: n => 0 }), null);
  assert.equal(T.command(G, { c: 'act', seat: 999, type: 'call' }), 'No such seat');
  const first = G.seats[G.toAct].id;
  assert.equal(T.command(G, { c: 'act', seat: first, type: 'fold' }), null);
  assert.equal(G.street, 'done');
  assert.equal(T.command(G, { c: 'nope' }), 'Unknown command');
  assert.equal(T.command(G, null), 'Unknown command');
  assert.equal(T.command(G, { c: 'setStack', seat: seat(G, 'Ben'), amount: 777 }), null);
  assert.equal(G.seats.find(s => s.name === 'Ben').stack, 777);
  assert.equal(T.command(G, { c: 'away', seat: seat(G, 'Ben') }), null);
  assert.equal(G.seats.find(s => s.name === 'Ben').away, true);
  assert.equal(T.command(G, { c: 'optLock', on: true }), null);
  assert.equal(G.locked, true);
  assert.equal(T.command(G, { c: 'remove', seat: seat(G, 'Ben') }), null);
  assert.equal(G.seats.length, 1);
});

test('blind clock: starts on the first deal, pauses, and manual levels never go below the first', () => {
  const G = E.newGame({ stack: 1000, sb: 5, bb: 10, levelMin: 10 });
  T.command(G, { c: 'addSeat', name: 'Ana' });
  assert.equal(T.command(G, { c: 'deal' }, { now: 1000 }), 'Need at least two players with chips');
  assert.equal(G.clock, undefined, 'a failed deal does not start the clock');
  T.command(G, { c: 'addSeat', name: 'Ben' });
  assert.match(T.command(G, { c: 'pause' }), /starts with the first deal/);
  assert.equal(T.command(G, { c: 'deal' }, { now: 1000 }), null);
  assert.deepEqual(G.clock, { start: 1000, pausedAt: 0 });
  assert.equal(T.clockLevel(G, 1000 + 25 * 60000).level, 2);
  assert.equal(T.command(G, { c: 'pause' }, { now: 1000 + 5 * 60000 }), null);
  assert.equal(T.clockLevel(G, 1000 + 60 * 60000).level, 0, 'paused clocks stand still');
  T.command(G, { c: 'pause' }, { now: 1000 + 65 * 60000 });
  assert.equal(T.clockLevel(G, 1000 + 70 * 60000).level, 1);
  const H = E.newGame({});
  assert.match(T.command(H, { c: 'lvlDown' }), /first level/);
  T.command(H, { c: 'lvlUp' });
  assert.equal(T.clockLevel(H, 0).level, 1);
  assert.equal(T.command(H, { c: 'lvlDown' }), null);
  assert.equal(T.clockLevel(H, 0).level, 0);
});
