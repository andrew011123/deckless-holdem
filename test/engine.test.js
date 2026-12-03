const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../shared/engine.js');
const Table = require('../shared/table.js');
const Box = { randInt: Table.randInt };

const P = s => s.split(' ').map(E.parse);
const ev = s => E.best(P(s));
const total = G => G.seats.reduce((t, s) => t + s.stack + s.committed - (G.street === 'done' ? s.committed : 0), 0);
const chips = G => G.seats.reduce((t, s) => t + s.stack, 0) + (E.between(G) ? 0 : E.potTotal(G));

function game(stacks, cfg) {
  const G = E.newGame(Object.assign({ sb: 5, bb: 10, stack: 1000, maxSeats: 10 }, cfg || {}));
  stacks.forEach((st, i) => { const s = E.addSeat(G, 'P' + i); s.stack = st; });
  return G;
}
/* deal a hand then overwrite hole cards and the deck so the board is known */
function rig(G, holes, board) {
  const deck = E.shuffledDeck(n => 0);
  assert.equal(E.startHand(G, deck), null);
  const used = new Set();
  Object.entries(holes).forEach(([i, cs]) => { G.seats[i].cards = P(cs); P(cs).forEach(c => used.add(c)); });
  const b = P(board);
  b.forEach(c => used.add(c));
  G.deck = b.concat([...Array(52).keys()].filter(c => !used.has(c)));
}
const A = (G, i, type, amount) => {
  const err = E.act(G, i, { type, amount });
  assert.equal(err, null, `seat ${i} ${type} ${amount ?? ''}: ${err}`);
};

/* ---------------- evaluator ---------------- */
test('every hand category, with names', () => {
  const cases = [
    ['As Ks Qs Js Ts 2d 3c', [8, 12], 'Royal flush'],
    ['9h 8h 7h 6h 5h Ac Ad', [8, 7], 'Straight flush, nine high'],
    ['Ah 2h 3h 4h 5h Kd Kc', [8, 3], 'Straight flush, five high'],
    ['7c 7d 7h 7s Kd 2c 3c', [7, 5, 11], 'Four of a kind, sevens'],
    ['Kc Kd Kh 5s 5d 2c 9h', [6, 11, 3], 'Full house, kings over fives'],
    ['Kc Kd Kh 5s 5d 5c 9h', [6, 11, 3], 'Full house, kings over fives'],
    ['Ah Jh 9h 4h 2h Kd Qc', [5, 12, 9, 7, 2, 0], 'Flush, ace high'],
    ['Ah Jh 9h 4h 2h 3h Qc', [5, 12, 9, 7, 2, 1], 'Flush, ace high'],
    ['Tc 9d 8h 7s 6c 2d 2h', [4, 8], 'Straight, ten high'],
    ['Ac 2d 3h 4s 5c Kd Qh', [4, 3], 'Straight, five high'],
    ['Ac Kd Qh Js Tc 2d 2h', [4, 12], 'Straight, ace high'],
    ['Qc Qd Qh 9s 4d 3c 2h', [3, 10, 7, 2], 'Three of a kind, queens'],
    ['Jc Jd 4h 4s Ad 9c 2h', [2, 9, 2, 12], 'Two pair, jacks and fours'],
    ['Jc Jd 4h 4s 9d 9c 2h', [2, 9, 7, 2], 'Two pair, jacks and nines'],
    ['Qc Qd 9h 7s 4d 3c 2h', [1, 10, 7, 5, 2], 'Pair of queens'],
    ['Ac Jd 9h 7s 4d 3c 2h', [0, 12, 9, 7, 5, 2], 'High card, ace']
  ];
  for (const [cs, v, name] of cases) {
    const h = ev(cs);
    assert.deepEqual(h.v, v, cs);
    assert.equal(h.name, name, cs);
  }
});

test('category order and near-misses', () => {
  const order = ['As Ks Qs Js Ts', '7c 7d 7h 7s Kd', 'Kc Kd Kh 5s 5d', 'Ah Jh 9h 4h 2h', 'Tc 9d 8h 7s 6c',
    'Qc Qd Qh 9s 4d', 'Jc Jd 4h 4s Ad', 'Qc Qd 9h 7s 4d', 'Ac Jd 9h 7s 4d'].map(s => ev(s).score);
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] > order[i], `rank ${i}`);
  assert.equal(ev('Ac Kd Qh Js 9c').v[0], 0, 'AKQJ9 is not a straight');
  assert.equal(ev('Ac 2d 3h 4s 6c').v[0], 0, 'A2346 is not a straight');
  assert.equal(ev('Qc Kd Ah 2s 3c').v[0], 0, 'no wrap-around straight');
  assert.ok(ev('6c 2d 3h 4s 5c').score > ev('Ac 2d 3h 4s 5c').score, 'six-high straight beats the wheel');
});

test('kickers and ties', () => {
  assert.ok(ev('Ac Ad Kh 7s 4d 3c 2h').score > ev('Ac Ad Qh 7s 4d 3c 2h').score, 'pair: K kicker beats Q');
  assert.ok(ev('Ac Ad Kh Qs 4d 3c 2h').score > ev('Ac Ad Kh Js 4d 3c 2h').score, 'pair: second kicker');
  assert.ok(ev('Kc Kd 8h 8s Ad 3c 2h').score > ev('Kc Kd 8h 8s Qd 3c 2h').score, 'two pair kicker');
  assert.ok(ev('9c 9d 9h As 2d').score > ev('9c 9d 9h Ks Qd').score, 'trips kicker');
  assert.ok(ev('Ah Kh 9h 4h 2h').score > ev('Ah Qh Jh 4h 2h').score, 'flush second card');
  assert.ok(ev('Qc Qd Qh 3s 3d').score > ev('Jc Jd Jh As Ad').score, 'full house trips first');
  /* board plays: both players use the same five */
  const board = 'As Ks Qd Jc Tc';
  assert.equal(ev('2h 3d ' + board).score, ev('4h 5d ' + board).score, 'board straight ties');
  assert.equal(ev('2h 3d Ac Ad Kh Kd Qc').score, ev('4h 5c Ac Ad Kh Kd Qc').score, 'two pair, same kicker from board');
  /* quads on board: kicker decides */
  assert.ok(ev('Ah 2d 7c 7d 7h 7s 3c').score > ev('Kh 2d 7c 7d 7h 7s 3c').score, 'quads kicker');
});

/* ---------------- blinds and positions ---------------- */
test('blinds, first to act, and button movement with 4 players', () => {
  const G = game([1000, 1000, 1000, 1000]);
  assert.equal(E.startHand(G, E.shuffledDeck(Box.randInt)), null);
  assert.equal(G.button, 0); assert.equal(G.sbSeat, 1); assert.equal(G.bbSeat, 2); assert.equal(G.toAct, 3);
  assert.equal(G.seats[1].bet, 5); assert.equal(G.seats[2].bet, 10); assert.equal(G.curBet, 10);
  assert.ok(G.seats.every(s => s.cards.length === 2));
  A(G, 3, 'call'); A(G, 0, 'call'); A(G, 1, 'call');
  assert.equal(G.toAct, 2, 'big blind gets the option');
  assert.equal(E.legal(G, 2).canCheck, true);
  assert.equal(E.legal(G, 2).canRaise, true);
  A(G, 2, 'check');
  assert.equal(G.street, 'flop'); assert.equal(G.board.length, 3);
  assert.equal(G.toAct, 1, 'small blind acts first after the flop');
  A(G, 1, 'fold'); A(G, 2, 'fold'); A(G, 3, 'fold');
  assert.equal(G.street, 'done'); assert.equal(G.seats[0].stack, 1030);
  assert.equal(E.startHand(G, E.shuffledDeck(Box.randInt)), null);
  assert.equal(G.button, 1); assert.equal(G.sbSeat, 2); assert.equal(G.bbSeat, 3); assert.equal(G.toAct, 0);
});

test('heads-up: button posts small blind, acts first preflop and last after', () => {
  const G = game([500, 500]);
  E.startHand(G, E.shuffledDeck(Box.randInt));
  assert.equal(G.button, 0); assert.equal(G.sbSeat, 0); assert.equal(G.bbSeat, 1);
  assert.equal(G.toAct, 0, 'button/small blind first preflop');
  A(G, 0, 'call');
  assert.equal(G.toAct, 1, 'big blind option');
  A(G, 1, 'check');
  assert.equal(G.street, 'flop');
  assert.equal(G.toAct, 1, 'big blind first postflop');
  A(G, 1, 'check'); A(G, 0, 'check');
  assert.equal(G.street, 'turn');
  E.act(G, 1, { type: 'fold' });
  E.startHand(G, E.shuffledDeck(Box.randInt));
  assert.equal(G.button, 1); assert.equal(G.sbSeat, 1); assert.equal(G.bbSeat, 0); assert.equal(G.toAct, 1);
});

test('busted seats are skipped; short blinds post all-in and the bet to call stays a full big blind', () => {
  const G = game([1000, 0, 4, 1000]);
  E.startHand(G, E.shuffledDeck(Box.randInt));
  assert.equal(G.seats[1].inHand, false);
  assert.equal(G.button, 0); assert.equal(G.sbSeat, 2); assert.equal(G.bbSeat, 3);
  assert.equal(G.seats[2].bet, 4); assert.equal(G.seats[2].allIn, true);
  assert.equal(G.curBet, 10); assert.equal(G.toAct, 0);
  assert.equal(E.legal(G, 0).toCall, 10);
});

test('everyone all-in from the blinds runs the board out', () => {
  const G = game([5, 10]);
  E.startHand(G, E.shuffledDeck(Box.randInt));
  assert.equal(G.street, 'done');
  assert.equal(G.board.length, 5);
  assert.equal(chips(G), 15);
});

/* ---------------- raises ---------------- */
test('minimum raise follows the last full raise; amounts are validated', () => {
  const G = game([5000, 5000, 5000, 5000], { sb: 50, bb: 100 });
  E.startHand(G, E.shuffledDeck(Box.randInt));
  assert.equal(E.legal(G, 3).minTo, 200);
  assert.match(E.act(G, 3, { type: 'raise', amount: 150 }), /Minimum is 200/);
  A(G, 3, 'raise', 300);
  assert.equal(E.legal(G, 0).minTo, 500);
  assert.match(E.act(G, 0, { type: 'raise', amount: 450 }), /Minimum is 500/);
  assert.match(E.act(G, 0, { type: 'raise', amount: 9000 }), /only have/);
  assert.match(E.act(G, 1, { type: 'call' }), /Not your turn/);
  A(G, 0, 'raise', 800);
  assert.equal(E.legal(G, 1).minTo, 1300);
  A(G, 1, 'fold'); A(G, 2, 'fold'); A(G, 3, 'call');
  assert.equal(G.street, 'flop');
  assert.equal(E.legal(G, 3).minTo, 100, 'minimum bet after the flop is one big blind');
  assert.match(E.act(G, 3, { type: 'bet', amount: 60 }), /Minimum is 100/);
  A(G, 3, 'bet', 100);
  A(G, 0, 'raise', 350);
  assert.equal(E.legal(G, 3).minTo, 600);
  assert.match(E.act(G, 3, { type: 'check' }), /call 250/);
});

test('a short all-in raise does not reopen betting for players who already acted', () => {
  const G = game([5000, 5000, 5000, 5000], { sb: 50, bb: 100 });
  G.seats[0].stack = 450;
  E.startHand(G, E.shuffledDeck(Box.randInt)); /* button 0, SB 1, BB 2, UTG 3 */
  A(G, 3, 'raise', 300);
  A(G, 0, 'allin');
  assert.equal(G.curBet, 450); assert.equal(G.minRaise, 200, 'short all-in keeps the last full raise size');
  assert.equal(E.legal(G, 1).canRaise, true, 'small blind has not acted, may raise');
  A(G, 1, 'fold');
  assert.equal(E.legal(G, 2).minTo, 650);
  A(G, 2, 'call');
  const L = E.legal(G, 3);
  assert.equal(L.canRaise, false, 'UTG only faced 150 more, less than a full raise');
  assert.match(E.act(G, 3, { type: 'raise', amount: 1000 }), /only call or fold/);
  assert.match(E.act(G, 3, { type: 'allin' }), /only call or fold/);
  A(G, 3, 'call');
  assert.equal(G.street, 'flop');
});

test('short all-ins that add up to a full raise do reopen betting', () => {
  const G = game([5000, 5000, 5000, 5000], { sb: 50, bb: 100 });
  G.seats[0].stack = 450; G.seats[1].stack = 570; /* SB posts 50, then has 520 more: all-in to 570 */
  E.startHand(G, E.shuffledDeck(Box.randInt));
  A(G, 3, 'raise', 300);
  A(G, 0, 'allin'); /* to 450, +150 */
  A(G, 1, 'allin'); /* to 570, +120 */
  assert.equal(G.curBet, 570); assert.equal(G.minRaise, 200);
  A(G, 2, 'call');
  assert.equal(E.legal(G, 3).canRaise, true, 'UTG now faces 270 more, at least a full raise');
  A(G, 3, 'raise', 1000);
});

test('a player facing only all-in opponents cannot raise', () => {
  const G = game([300, 5000]);
  E.startHand(G, E.shuffledDeck(Box.randInt));
  A(G, 0, 'allin');
  const L = E.legal(G, 1);
  assert.equal(L.canRaise, false);
  assert.equal(L.toCall, 290);
});

/* ---------------- pots ---------------- */
test('side pots with three all-ins of different sizes, plus an uncalled bet returned', () => {
  const G = game([100, 300, 600, 1000], { sb: 5, bb: 10 });
  rig(G, { 0: 'As Ah', 1: 'Ks Kh', 2: 'Qs Qh', 3: '7c 2d' }, 'Ad Kd Qd 3s 4h');
  /* button 0, SB 1, BB 2, UTG 3 */
  A(G, 3, 'raise', 1000); A(G, 0, 'allin'); A(G, 1, 'allin'); A(G, 2, 'allin');
  assert.equal(G.street, 'done');
  const pots = G.result.pots.map(p => [p.amount, p.winners]);
  assert.deepEqual(pots, [[400, [0]], [600, [1]], [600, [2]]]);
  assert.deepEqual(G.seats.map(s => s.stack), [400, 600, 600, 400]);
  assert.equal(G.seats[3].returned, 400, 'uncalled 400 goes back');
  assert.ok(G.seats.every(s => s.shown), 'all-in showdown tables every hand');
  assert.equal(chips(G), 2000);
});

test('short stack wins the main pot, side pot goes elsewhere, folded chips stay in', () => {
  const G = game([1000, 200, 1000, 500], { sb: 10, bb: 20 });
  rig(G, { 0: '9c 9d', 1: 'Ac Ad', 2: 'Kc Kd', 3: '2c 7h' }, 'As 5d 8h Jc 3s');
  A(G, 3, 'raise', 100); A(G, 0, 'call'); A(G, 1, 'allin'); A(G, 2, 'raise', 600); A(G, 3, 'fold'); A(G, 0, 'call');
  /* committed: 600, 200, 600, 100 → main 200*3+100 = 700 (A wins), side 400*2 = 800 (K wins) */
  assert.equal(G.street, 'flop');
  A(G, 2, 'check'); A(G, 0, 'check');
  A(G, 2, 'check'); A(G, 0, 'check');
  A(G, 2, 'check'); A(G, 0, 'check');
  assert.equal(G.street, 'done');
  assert.deepEqual(G.result.pots.map(p => [p.amount, p.winners]), [[700, [1]], [800, [2]]]);
  assert.deepEqual(G.seats.map(s => s.stack), [400, 700, 1200, 400]);
  assert.equal(chips(G), 2700);
});

test('split pot gives the odd chip to the first winner left of the button', () => {
  const G = game([1000, 1000, 1000], { sb: 5, bb: 10 });
  rig(G, { 0: '2c 3d', 1: '2h 3s', 2: '4c 4d' }, 'Ac Kd Qh Js Tc');
  /* button 0, SB 1, BB 2, UTG = 0 */
  A(G, 0, 'call'); A(G, 1, 'raise', 25); A(G, 2, 'fold'); A(G, 0, 'call');
  /* pot = 25 + 25 + 10 = 60: board straight, three-way? seat 2 folded, so 0 and 1 split 60 evenly */
  for (let k = 0; k < 6; k++) A(G, G.toAct, 'check');
  assert.deepEqual(G.result.pots[0].winners, [1, 0]);
  assert.equal(G.seats[1].stack, 1005); assert.equal(G.seats[0].stack, 1005);
  /* force an odd pot */
  const H = game([1000, 1000, 1000], { sb: 5, bb: 10 });
  rig(H, { 0: '2c 3d', 1: '2h 3s', 2: '4c 4d' }, 'Ac Kd Qh Js Tc');
  A(H, 0, 'call'); A(H, 1, 'call'); A(H, 2, 'raise', 21); A(H, 0, 'fold'); A(H, 1, 'call');
  /* pot = 10 + 21 + 21 = 52 wait: seat0 folded 10 → pot 52, split between 1 and 2? seat 2 has 44 = pair of fours on straight board → board plays */
  for (let k = 0; k < 6; k++) A(H, H.toAct, 'check');
  const p = H.result.pots[0];
  assert.equal(p.amount, 52);
  assert.deepEqual(p.winners, [1, 2]);
  assert.equal(H.seats[1].stack, 1000 - 21 + 26); assert.equal(H.seats[2].stack, 1000 - 21 + 26);
  const O = game([1000, 1000, 1000], { sb: 5, bb: 10 });
  rig(O, { 0: '2c 3d', 1: '2h 3s', 2: '4c 4d' }, 'Ac Kd Qh Js Tc');
  A(O, 0, 'raise', 21); A(O, 1, 'fold'); A(O, 2, 'call');
  /* pot = 21 + 5 + 21 = 47, odd: seat 2 is first left of button 0 among winners [2, 0] */
  for (let k = 0; k < 6; k++) A(O, O.toAct, 'check');
  assert.deepEqual(O.result.pots[0].winners, [2, 0]);
  assert.equal(O.seats[2].stack, 1000 - 21 + 24); assert.equal(O.seats[0].stack, 1000 - 21 + 23);
});

test('uncontested pot: last bet is returned, winner is not shown', () => {
  const G = game([1000, 1000, 1000]);
  E.startHand(G, E.shuffledDeck(Box.randInt));
  A(G, 0, 'raise', 60); A(G, 1, 'fold'); A(G, 2, 'fold');
  assert.equal(G.result.uncontested, 1 === 1);
  assert.equal(G.seats[0].stack, 1015);
  assert.equal(G.seats[0].shown, false);
  assert.equal(E.reveal(G, 0), null);
  assert.equal(G.seats[0].shown, true);
});

/* ---------------- full hand ---------------- */
test('full 4-player hand from deal to showdown', () => {
  const G = game([1000, 1000, 1000, 1000], { sb: 5, bb: 10 });
  rig(G, { 0: 'Ah Kh', 1: '9s 9c', 2: '7d 2c', 3: 'Qc Jc' }, 'Kd 9d 4h Tc 8c');
  /* button 0, SB 1, BB 2, UTG 3 */
  A(G, 3, 'call'); A(G, 0, 'raise', 40); A(G, 1, 'call'); A(G, 2, 'fold'); A(G, 3, 'call');
  assert.equal(G.street, 'flop'); assert.equal(E.potTotal(G), 130);
  assert.equal(G.toAct, 1);
  A(G, 1, 'check'); A(G, 3, 'check'); A(G, 0, 'bet', 65); A(G, 1, 'raise', 200); A(G, 3, 'fold'); A(G, 0, 'call');
  assert.equal(G.street, 'turn'); assert.equal(E.potTotal(G), 530);
  A(G, 1, 'bet', 300); A(G, 0, 'call');
  assert.equal(G.street, 'river'); assert.equal(G.board.length, 5);
  A(G, 1, 'check'); A(G, 0, 'check');
  assert.equal(G.street, 'done');
  assert.equal(G.result.pots.length, 1);
  assert.deepEqual(G.result.pots[0].winners, [1]);
  assert.equal(G.result.pots[0].hand, 'Three of a kind, nines');
  assert.equal(G.seats[1].stack, 1000 - 540 + 1130);
  assert.equal(G.seats[0].shown, false, 'loser may muck');
  assert.equal(G.seats[1].shown, true, 'winner shows');
  assert.equal(chips(G), 4000);
  const v = E.publicView(G);
  assert.equal(v.p[0][7], 0, 'mucked cards are not in the public view');
  assert.deepEqual(v.p[1][7], G.seats[1].cards);
  assert.equal(v.p[2][7], 0);
});

/* ---------------- random play: chips conserved, never stuck ---------------- */
test('2,000 random hands keep chips constant and always have a legal actor', () => {
  let seed = 12345;
  const rnd = n => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let g = 0; g < 40; g++) {
    const n = 2 + rnd(9);
    const sb = 1 + rnd(25);
    const G = game(Array.from({ length: n }, () => 50 + rnd(3000)), { sb, bb: sb * (1 + rnd(3)) });
    const start = chips(G);
    for (let h = 0; h < 50; h++) {
      if (E.startHand(G, E.shuffledDeck(rnd))) break;
      let guard = 0;
      while (G.street !== 'done') {
        assert.ok(++guard < 500, 'hand did not finish');
        const i = G.toAct;
        const L = E.legal(G, i);
        assert.ok(L, `no legal actor on ${G.street}`);
        const r = rnd(10);
        let a;
        if (r < 2) a = { type: L.canCheck ? 'check' : 'fold' };
        else if (r < 6 || !L.canRaise) a = { type: L.canCheck ? 'check' : 'call' };
        else if (r < 8) a = { type: 'raise', amount: L.minTo + rnd(Math.max(1, L.maxTo - L.minTo + 1)) };
        else a = { type: 'allin' };
        assert.equal(E.act(G, i, a), null);
        assert.ok(G.seats.every(s => s.stack >= 0));
        assert.equal(chips(G), start);
      }
      assert.equal(chips(G), start);
      assert.equal(G.board.length === 5 || G.result.uncontested, true);
    }
  }
});

/* ---------------- randomness ---------------- */
test('shuffle is a permutation and randInt stays in range', () => {
  const d = E.shuffledDeck(Box.randInt);
  assert.deepEqual([...d].sort((a, b) => a - b), [...Array(52).keys()]);
  const counts = Array(6).fill(0);
  for (let i = 0; i < 60000; i++) counts[Box.randInt(6)]++;
  counts.forEach(c => assert.ok(c > 9400 && c < 10600, `bucket ${c}`));
});

test('small blind is never larger than the big blind', () => {
  const G = E.newGame({ sb: 15, bb: 10 });
  assert.equal(G.cfg.sb, 10);
});

test('blind levels step up', () => {
  assert.deepEqual(E.blindsAt({ sb: 5, bb: 10 }, 0), { sb: 5, bb: 10 });
  assert.deepEqual(E.blindsAt({ sb: 5, bb: 10 }, 1), { sb: 10, bb: 20 });
  assert.deepEqual(E.blindsAt({ sb: 5, bb: 10 }, 99), { sb: 1000, bb: 2000 });
});

test('seats: rebuy and removal rules', () => {
  const G = game([0, 1000, 1000]);
  assert.equal(E.rebuy(G, 0), null);
  assert.equal(G.seats[0].stack, 1000); assert.equal(G.seats[0].buyins, 2);
  assert.match(E.rebuy(G, 1), /out of chips/);
  E.startHand(G, E.shuffledDeck(Box.randInt));
  assert.match(E.removeSeat(G, 1), /Wait/);
  while (G.street !== 'done') A(G, G.toAct, 'fold');
  assert.equal(E.removeSeat(G, 1), null);
  assert.equal(G.seats.length, 2);
});

test('setStack: counted starting stack, counted rebuy, and standings stay honest', () => {
  const G = game([1000, 1000]);
  assert.equal(E.setStack(G, 0, 1250.6), null, 'before the first hand it just sets the stack');
  assert.equal(G.seats[0].stack, 1250); assert.equal(G.seats[0].buyins, 1); assert.equal(E.paidOf(G, G.seats[0]), 1250);
  assert.match(E.setStack(G, 0, 0), /at least 1/);
  assert.match(E.setStack(G, 9, 10), /No such seat/);
  E.startHand(G, E.shuffledDeck(Box.randInt));
  assert.match(E.setStack(G, 1, 500), /Wait/);
  while (G.street !== 'done') A(G, G.toAct, 'allin');
  const loser = G.seats.findIndex(s => s.stack === 0);
  if (loser >= 0) {
    const paidBefore = E.paidOf(G, G.seats[loser]);
    assert.equal(E.setStack(G, loser, 800), null, 'out of chips after a hand: a rebuy');
    assert.equal(G.seats[loser].buyins, 2);
    assert.equal(E.paidOf(G, G.seats[loser]), paidBefore + 800);
    G.cfg.rebuy = false;
    G.seats[loser].stack = 0;
    assert.match(E.setStack(G, loser, 800), /Rebuys are off/);
  }
  /* old saved seats without paid fall back to buy-ins times the starting stack */
  const H = game([1000]);
  delete H.seats[0].paid; H.seats[0].buyins = 3;
  assert.equal(E.paidOf(H, H.seats[0]), 3000);
  assert.equal(E.rebuy(H, 0), 'Rebuy only when out of chips');
  H.seats[0].stack = 0;
  assert.equal(E.rebuy(H, 0), null);
  assert.equal(E.paidOf(H, H.seats[0]), 4000);
});
