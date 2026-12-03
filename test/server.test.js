const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createApp } = require('../server/app.js');

/* deterministic shuffles for repeatable hands */
function seeded(seed) { return n => { seed = (seed * 16807) % 2147483647; return seed % n; }; }

async function start(opts) {
  const app = createApp(Object.assign({ randInt: seeded(7) }, opts || {}));
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();
  return Object.assign(app, { base: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/ws` });
}

/* A test socket that records every message it receives. */
function client(url) {
  const ws = new WebSocket(url);
  const inbox = [];
  const waiters = [];
  let cursor = 0;
  ws.on('message', d => {
    inbox.push(JSON.parse(String(d)));
    for (const w of [...waiters]) w.check();
  });
  const c = {
    ws, inbox,
    ready: new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }),
    send: m => ws.send(JSON.stringify(m)),
    /* next message after the cursor that matches */
    waitFor(pred, ms = 3000) {
      return new Promise((resolve, reject) => {
        const w = {
          check() {
            for (let i = cursor; i < inbox.length; i++) {
              if (pred(inbox[i])) { cursor = i + 1; waiters.splice(waiters.indexOf(w), 1); clearTimeout(w.timer); resolve(inbox[i]); return true; }
            }
            return false;
          }
        };
        waiters.push(w);
        if (w.check()) return;
        w.timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error('timed out waiting; last: ' + JSON.stringify(inbox[inbox.length - 1]).slice(0, 300))); }, ms);
      });
    },
    close: () => ws.close()
  };
  return c;
}
const state = m => m.t === 'state';

/* Every hole card a connection was sent, as { seatId, cards, street }. */
function cardsSeen(inbox) {
  const out = [];
  for (const m of inbox) {
    if (!state(m)) continue;
    if (m.me && m.me.cards && m.me.cards.length) out.push({ seatId: m.me.id, cards: m.me.cards, street: m.v.st, via: 'me' });
    if (m.v) for (const p of m.v.p) if (Array.isArray(p[7])) out.push({ seatId: p[0], cards: p[7], street: m.v.st, via: 'view' });
    if (m.g) {
      for (const s of m.g.seats) if (s.cards && s.cards.length) out.push({ seatId: s.id, cards: s.cards, street: m.g.street, via: 'host', remote: s.remote, shown: s.shown });
      assert.deepEqual(m.g.deck, [], 'the host never gets the deck');
      if (m.g.result) assert.deepEqual(m.g.result.hands, {}, 'the host never gets showdown hands it was not shown');
    }
  }
  return out;
}

async function setupTable(srv, names, cfg) {
  const host = client(srv.wsUrl);
  await host.ready;
  host.send({ t: 'host', cfg: Object.assign({ stack: 1000, sb: 5, bb: 10 }, cfg || {}) });
  const { code, token } = await host.waitFor(m => m.t === 'hosted');
  const players = {};
  for (const name of names) {
    const c = client(srv.wsUrl);
    await c.ready;
    c.send({ t: 'join', code, name });
    const j = await c.waitFor(m => m.t === 'joined');
    players[name] = Object.assign(c, { seatId: j.seatId, token: j.token });
  }
  await host.waitFor(m => state(m) && m.g.seats.length === names.length);
  return { host, code, hostToken: token, players };
}

/* Check or call until the hand ends, acting as whoever is to act. Returns the final public view. */
async function playDown(players, watcher, v) {
  for (let guard = 0; v.st !== 'done' && guard < 30; guard++) {
    const actorId = v.p[v.ta][0];
    const actor = Object.values(players).find(p => p.seatId === actorId);
    actor.send({ t: 'cmd', c: 'act', type: v.lg[0] > 0 ? 'call' : 'check', turn: v.t });
    const t0 = v.t;
    v = (await watcher.waitFor(m => state(m) && m.v.t > t0)).v;
  }
  return v;
}

test('two phones play a hand; each only ever receives its own hole cards', async () => {
  const srv = await start();
  try {
    const { host, players } = await setupTable(srv, ['Ana', 'Ben']);
    const { Ana, Ben } = players;
    assert.ok(/^[a-f0-9]{32}$/.test(Ana.token), 'each phone gets a reconnect token');

    /* a phone can't run the table */
    Ana.send({ t: 'cmd', c: 'deal' });
    assert.match((await Ana.waitFor(m => m.t === 'error')).msg, /Only the host/);

    host.send({ t: 'cmd', c: 'deal' });
    const a = await Ana.waitFor(m => state(m) && m.v.st === 'pre');
    const b = await Ben.waitFor(m => state(m) && m.v.st === 'pre');
    assert.equal(a.me.cards.length, 2);
    assert.equal(b.me.cards.length, 2);
    assert.equal(new Set([...a.me.cards, ...b.me.cards]).size, 4, 'four different cards');

    /* acting out of turn is refused, and a stale turn number too */
    const v = a.v;
    const notActor = v.p[v.ta][0] === Ana.seatId ? Ben : Ana;
    notActor.send({ t: 'cmd', c: 'act', type: 'call', turn: v.t });
    assert.match((await notActor.waitFor(m => m.t === 'error')).msg, /Not your turn/);
    const actor = notActor === Ana ? Ben : Ana;
    actor.send({ t: 'cmd', c: 'act', type: 'call', turn: v.t - 1 });
    assert.match((await actor.waitFor(m => m.t === 'error')).msg, /moved on/);

    const end = await playDown(players, Ana, v);
    assert.equal(end.st, 'done');
    assert.equal(end.b.length, 5);
    assert.equal(end.p.reduce((t, p) => t + p[2], 0), 2000, 'chips are conserved');
    const shownIds = new Set(end.p.filter(p => Array.isArray(p[7])).map(p => p[0]));
    assert.ok(shownIds.size >= 1, 'the winner shows');

    const own = { [Ana.seatId]: a.me.cards, [Ben.seatId]: b.me.cards };
    for (const [me, sock] of [[Ana.seatId, Ana], [Ben.seatId, Ben]]) {
      for (const x of cardsSeen(sock.inbox)) {
        assert.deepEqual(x.cards, own[x.seatId], 'cards sent are the real ones');
        if (x.seatId === me) continue;
        assert.equal(x.via, 'view', 'other players’ cards only ever arrive in the public view');
        assert.equal(x.street, 'done', 'and only after the hand is over');
        assert.ok(shownIds.has(x.seatId), 'and only when that player was shown');
      }
    }
    for (const x of cardsSeen(host.inbox)) {
      assert.equal(x.street, 'done', 'the table device sees phone cards only once shown');
      assert.ok(shownIds.has(x.seatId));
    }

    /* the loser mucked: their cards never reached anyone else */
    const mucked = Object.keys(own).map(Number).filter(id => !shownIds.has(id));
    for (const id of mucked) {
      const others = [host, Ana, Ben].filter(s => s.seatId !== id);
      for (const s of others) assert.ok(!cardsSeen(s.inbox).some(x => x.seatId === id), 'mucked cards stay private');
    }
    for (const s of [host, Ana, Ben]) s.close();
  } finally { await srv.close(); }
});

test('a phone that reconnects with its token gets its seat and the same cards back; its name cannot be taken', async () => {
  const srv = await start();
  try {
    const { host, code, players } = await setupTable(srv, ['Ana', 'Ben']);
    host.send({ t: 'cmd', c: 'deal' });
    const before = await players.Ana.waitFor(m => state(m) && m.v.st === 'pre');
    players.Ana.close();
    await host.waitFor(m => state(m) && !m.on.includes(players.Ana.seatId));

    const thief = client(srv.wsUrl);
    await thief.ready;
    thief.send({ t: 'join', code, name: 'ana' });
    const err = await thief.waitFor(m => m.t === 'error');
    assert.equal(err.code, 'name_taken');
    assert.ok(!cardsSeen(thief.inbox).length, 'no cards for an impostor');

    const back = client(srv.wsUrl);
    await back.ready;
    back.send({ t: 'join', code, name: 'Whoever', token: players.Ana.token });
    const j = await back.waitFor(m => m.t === 'joined');
    assert.equal(j.seatId, players.Ana.seatId);
    assert.equal(j.name, 'Ana');
    const s = await back.waitFor(m => state(m));
    assert.deepEqual(s.me.cards, before.me.cards);
    await host.waitFor(m => state(m) && m.on.includes(players.Ana.seatId));

    /* host refresh: rehost with the host token */
    const host2 = client(srv.wsUrl);
    await host2.ready;
    host2.send({ t: 'rehost', code, token: 'f'.repeat(32) });
    assert.equal((await host2.waitFor(m => m.t === 'error')).code, 'not_found');
    const hostToken = host.inbox.find(m => m.t === 'hosted').token;
    host2.send({ t: 'rehost', code, token: hostToken });
    await host2.waitFor(m => m.t === 'hosted');
    const hs = await host2.waitFor(m => state(m));
    assert.equal(hs.g.street, 'pre');
    for (const x of [host, players.Ben, thief, back, host2]) x.close();
  } finally { await srv.close(); }
});

test('seats on the host device: the host sees those cards and no phone does; host rules are enforced', async () => {
  const srv = await start();
  try {
    const { host, code, players } = await setupTable(srv, ['Ana']);
    host.send({ t: 'cmd', c: 'addSeat', name: 'Cy' });
    const st = await host.waitFor(m => state(m) && m.g.seats.length === 2);
    const cy = st.g.seats.find(s => s.name === 'Cy');
    assert.equal(cy.remote, false);
    host.send({ t: 'cmd', c: 'deal' });
    const h = await host.waitFor(m => state(m) && m.g.street === 'pre');
    assert.equal(h.g.seats.find(s => s.id === cy.id).cards.length, 2, 'the host device holds Cy’s cards');
    assert.deepEqual(h.g.seats.find(s => s.id === players.Ana.seatId).cards, [], 'but not Ana’s');
    await players.Ana.waitFor(m => state(m) && m.v.st === 'pre');
    assert.ok(!cardsSeen(players.Ana.inbox).some(x => x.seatId === cy.id), 'Ana never sees Cy’s cards');

    /* the host may act for a phone player, but may not show their cards for them */
    const toAct = h.g.toAct;
    host.send({ t: 'cmd', c: 'act', seat: h.g.seats[toAct].id, type: 'fold' });
    const done = await host.waitFor(m => state(m) && m.g.street === 'done');
    assert.ok(done.g.result.uncontested);
    host.send({ t: 'cmd', c: 'show', seat: players.Ana.seatId });
    const e = await host.waitFor(m => m.t === 'error');
    assert.match(e.msg, /Only that player/);

    /* counted stack, lock, remove, end */
    host.send({ t: 'cmd', c: 'setStack', seat: players.Ana.seatId, amount: 1250 });
    await host.waitFor(m => state(m) && m.g.seats.find(s => s.id === players.Ana.seatId).stack === 1250);
    host.send({ t: 'cmd', c: 'optLock', on: true });
    await host.waitFor(m => state(m) && m.g.locked);
    const late = client(srv.wsUrl);
    await late.ready;
    late.send({ t: 'join', code, name: 'Dee' });
    assert.equal((await late.waitFor(m => m.t === 'error')).code, 'locked');
    host.send({ t: 'cmd', c: 'remove', seat: players.Ana.seatId });
    await players.Ana.waitFor(m => m.t === 'removed');
    host.send({ t: 'cmd', c: 'end' });
    await host.waitFor(m => m.t === 'ended');
    late.send({ t: 'join', code, name: 'Dee' });
    assert.equal((await late.waitFor(m => m.t === 'error' && m.code !== 'locked')).code, 'not_found');
    for (const x of [host, players.Ana, late]) x.close();
  } finally { await srv.close(); }
});

test('bad messages and bad setups get errors, not crashes', async () => {
  const srv = await start();
  try {
    const c = client(srv.wsUrl);
    await c.ready;
    c.ws.send('not json');
    assert.equal((await c.waitFor(m => m.t === 'error')).msg, 'Bad message');
    c.send({ t: 'cmd', c: 'deal' });
    assert.match((await c.waitFor(m => m.t === 'error')).msg, /not at a table/);
    c.send({ t: 'host', cfg: { sb: 50, bb: 10 } });
    assert.equal((await c.waitFor(m => m.t === 'error')).during, 'host');
    c.send({ t: 'nonsense' });
    assert.equal((await c.waitFor(m => m.t === 'error')).msg, 'Unknown message');
    c.send({ t: 'ping' });
    await c.waitFor(m => m.t === 'pong');
    c.close();
  } finally { await srv.close(); }
});

test('HTTP: static client, config, and chip counting on and off', async () => {
  const off = await start();
  try {
    const html = await (await fetch(off.base + '/')).text();
    assert.match(html, /<title>Deckless Hold'em<\/title>/);
    assert.equal((await fetch(off.base + '/shared/engine.js')).status, 200);
    assert.deepEqual(await (await fetch(off.base + '/api/config')).json(), { chipCount: false });
    const r = await fetch(off.base + '/api/count-chips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'off');
    assert.deepEqual(await (await fetch(off.base + '/healthz')).json(), { ok: true });
  } finally { await off.close(); }

  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: '{"counts":[{"color":"Red","count":7,"confidence":0.8}],"notes":""}' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const on = await start({ apiKey: 'test-key', fetch: fakeFetch, countsPerMinute: 3 });
  try {
    assert.deepEqual(await (await fetch(on.base + '/api/config')).json(), { chipCount: true });
    const body = JSON.stringify({ image: 'data:image/jpeg;base64,' + Buffer.from('jpegbytes').toString('base64'), chips: [{ id: 'red', name: 'Red', hex: '#d3263a' }] });
    const post = () => fetch(on.base + '/api/count-chips', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const r = await post();
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.result.counts, { red: 7 });
    assert.equal(calls[0].init.headers['x-api-key'], 'test-key');
    assert.equal(calls[0].body.messages[0].content[0].source.media_type, 'image/jpeg');
    const big = await fetch(on.base + '/api/count-chips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: 'A'.repeat(13 * 1024 * 1024) }) });
    assert.equal(big.status, 413, 'bodies over the limit are refused before reaching Claude');
    assert.equal((await post()).status, 200);
    assert.equal((await post()).status, 429, 'per-address limit protects the key');
    assert.equal(calls.length, 2);
  } finally { await on.close(); }
});
