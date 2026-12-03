/* Deckless engine: pure No-Limit Hold'em rules. No DOM, no clock, no randomness except the injected deck. */
const Engine = (() => {
  'use strict';
  const RANKS = '23456789TJQKA';
  const SUITS = 'shdc';
  const RANK_NAME = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'jack', 'queen', 'king', 'ace'];
  const RANK_PLURAL = ['twos', 'threes', 'fours', 'fives', 'sixes', 'sevens', 'eights', 'nines', 'tens', 'jacks', 'queens', 'kings', 'aces'];
  const LEVEL_MULT = [1, 2, 3, 4, 6, 8, 10, 15, 20, 30, 40, 60, 80, 100, 150, 200];

  const rankOf = c => c >> 2;
  const suitOf = c => c & 3;
  const cardStr = c => RANKS[rankOf(c)] + SUITS[suitOf(c)];
  const parse = s => RANKS.indexOf(s[0].toUpperCase()) * 4 + SUITS.indexOf(s[1].toLowerCase());
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

  /* ---------- hand evaluation ---------- */
  function eval5(cs) {
    const rs = cs.map(rankOf).sort((a, b) => b - a);
    const flush = cs.every(c => suitOf(c) === suitOf(cs[0]));
    const cnt = new Map();
    for (const r of rs) cnt.set(r, (cnt.get(r) || 0) + 1);
    const g = [...cnt.entries()].map(([r, n]) => [n, r]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    let sh = -1;
    if (cnt.size === 5) {
      if (rs[0] - rs[4] === 4) sh = rs[0];
      else if (rs[0] === 12 && rs[1] === 3 && rs[4] === 0) sh = 3; /* wheel A-2-3-4-5 plays five-high */
    }
    if (sh >= 0 && flush) return [8, sh];
    if (g[0][0] === 4) return [7, g[0][1], g[1][1]];
    if (g[0][0] === 3 && g[1][0] === 2) return [6, g[0][1], g[1][1]];
    if (flush) return [5, ...rs];
    if (sh >= 0) return [4, sh];
    if (g[0][0] === 3) return [3, g[0][1], g[1][1], g[2][1]];
    if (g[0][0] === 2 && g[1][0] === 2) return [2, g[0][1], g[1][1], g[2][1]];
    if (g[0][0] === 2) return [1, g[0][1], g[1][1], g[2][1], g[3][1]];
    return [0, ...rs];
  }
  function scoreNum(a) {
    let n = 0;
    for (let i = 0; i < 6; i++) n = n * 16 + (a[i] ?? 0);
    return n;
  }
  function best(cards) {
    let top = null;
    const n = cards.length;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++)
      for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
        const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
        const v = eval5(five);
        const s = scoreNum(v);
        if (!top || s > top.score) top = { score: s, v, cards: five };
      }
    if (n === 5 && !top) top = { score: scoreNum(eval5(cards)), v: eval5(cards), cards };
    top.name = handName(top.v);
    return top;
  }
  function handName(v) {
    const [cat, a, b] = v;
    switch (cat) {
      case 8: return a === 12 ? 'Royal flush' : `Straight flush, ${RANK_NAME[a]} high`;
      case 7: return `Four of a kind, ${RANK_PLURAL[a]}`;
      case 6: return `Full house, ${RANK_PLURAL[a]} over ${RANK_PLURAL[b]}`;
      case 5: return `Flush, ${RANK_NAME[a]} high`;
      case 4: return `Straight, ${RANK_NAME[a]} high`;
      case 3: return `Three of a kind, ${RANK_PLURAL[a]}`;
      case 2: return `Two pair, ${RANK_PLURAL[a]} and ${RANK_PLURAL[b]}`;
      case 1: return `Pair of ${RANK_PLURAL[a]}`;
      default: return `High card, ${RANK_NAME[a]}`;
    }
  }

  /* ---------- deck ---------- */
  /* randInt(n) must return a uniform integer in [0, n). */
  function shuffledDeck(randInt) {
    const d = Array.from({ length: 52 }, (_, i) => i);
    for (let i = 51; i > 0; i--) {
      const j = randInt(i + 1);
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  /* ---------- blinds ---------- */
  function blindsAt(cfg, level) {
    const m = LEVEL_MULT[Math.min(level, LEVEL_MULT.length - 1)];
    return { sb: cfg.sb * m, bb: cfg.bb * m };
  }

  /* ---------- game state ---------- */
  function newGame(cfg) {
    const c = Object.assign({ stack: 1000, sb: 5, bb: 10, levelMin: 0, maxSeats: 9, rebuy: true }, cfg || {});
    c.bb = Math.max(1, Math.floor(c.bb)); c.sb = Math.max(1, Math.min(c.bb, Math.floor(c.sb)));
    return {
      cfg: c, seats: [], nextId: 1, handNo: 0, button: -1, sbSeat: -1, bbSeat: -1,
      street: 'idle', board: [], deck: [], toAct: -1, curBet: 0, minRaise: c.bb,
      sb: c.sb, bb: c.bb, level: 0, turn: 0, runout: false, result: null, lastAction: '', log: []
    };
  }
  function freshHandFields(s) {
    Object.assign(s, { bet: 0, committed: 0, folded: false, allIn: false, cards: [], acted: false, lastLevel: 0, inHand: false, last: '', shown: false, returned: 0 });
  }
  function addSeat(G, name, extra) {
    if (G.seats.length >= G.cfg.maxSeats) return null;
    const s = Object.assign({ id: G.nextId++, name, stack: G.cfg.stack, buyins: 1, paid: G.cfg.stack, away: false, remote: false }, extra || {});
    freshHandFields(s);
    G.seats.push(s);
    return s;
  }
  function between(G) { return G.street === 'idle' || G.street === 'done'; }
  function removeSeat(G, idx) {
    const s = G.seats[idx];
    if (!s) return 'No such seat';
    if (!between(G) && s.inHand) return 'Wait until this hand ends';
    G.seats.splice(idx, 1);
    if (G.button >= idx) G.button = G.button - 1;
    if (G.button < 0 && G.handNo > 0 && G.seats.length) G.button = G.seats.length - 1;
    if (G.toAct > idx) G.toAct--;
    if (G.sbSeat > idx) G.sbSeat--;
    if (G.bbSeat > idx) G.bbSeat--;
    if (between(G)) { G.sbSeat = -1; G.bbSeat = -1; }
    if (G.result) G.result = null;
    return null;
  }
  function rebuy(G, idx) {
    const s = G.seats[idx];
    if (!s) return 'No such seat';
    if (!G.cfg.rebuy) return 'Rebuys are off';
    if (s.stack > 0) return 'Rebuy only when out of chips';
    if (!between(G) && s.inHand) return 'Wait until this hand ends';
    s.paid = paidOf(G, s) + G.cfg.stack;
    s.stack += G.cfg.stack;
    s.buyins++;
    return null;
  }
  /* Total a seat has bought in for. Older saved games have no paid field. */
  function paidOf(G, s) { return Number.isFinite(s.paid) ? s.paid : s.buyins * G.cfg.stack; }
  /* Set a seat's stack to a counted amount (for example from a chip photo).
     Out of chips after a hand has been played: it is a rebuy. Otherwise the difference counts as bought in or cashed out. */
  function setStack(G, idx, amount) {
    const s = G.seats[idx];
    if (!s) return 'No such seat';
    const a = Math.floor(Number(amount));
    if (!Number.isFinite(a) || a < 1) return 'A stack needs at least 1 chip';
    if (a > 1e9) return 'That stack is too big';
    if (!between(G) && s.inHand) return 'Wait until this hand ends';
    const isRebuy = s.stack === 0 && G.handNo > 0;
    if (isRebuy && !G.cfg.rebuy) return 'Rebuys are off';
    s.paid = paidOf(G, s) + a - s.stack;
    if (isRebuy) s.buyins++;
    s.stack = a;
    return null;
  }

  const live = s => s.inHand && !s.folded;
  const canAct = s => live(s) && !s.allIn;

  function nextIdx(G, from, pred) {
    const n = G.seats.length;
    for (let k = 1; k <= n; k++) {
      const i = (((from + k) % n) + n) % n;
      if (pred(G.seats[i], i)) return i;
    }
    return -1;
  }

  function put(G, s, amt) {
    const a = Math.min(amt, s.stack);
    s.stack -= a;
    s.bet += a;
    s.committed += a;
    if (s.stack === 0) s.allIn = true;
    return a;
  }

  function startHand(G, deck) {
    if (!between(G)) return 'A hand is already running';
    const eligible = G.seats.map((s, i) => (s.stack > 0 && !s.away ? i : -1)).filter(i => i >= 0);
    if (eligible.length < 2) return 'Need at least two players with chips';
    const { sb, bb } = blindsAt(G.cfg, G.level);
    G.sb = sb; G.bb = bb;
    G.handNo++;
    G.seats.forEach(freshHandFields);
    eligible.forEach(i => { G.seats[i].inHand = true; });
    const inH = s => s.inHand;
    G.button = G.button < 0 ? eligible[0] : nextIdx(G, G.button, inH);
    if (eligible.length === 2) {
      G.sbSeat = G.button;
      G.bbSeat = nextIdx(G, G.button, inH);
    } else {
      G.sbSeat = nextIdx(G, G.button, inH);
      G.bbSeat = nextIdx(G, G.sbSeat, inH);
    }
    put(G, G.seats[G.sbSeat], sb);
    G.seats[G.sbSeat].last = 'Small blind';
    put(G, G.seats[G.bbSeat], bb);
    G.seats[G.bbSeat].last = 'Big blind';
    G.curBet = bb;
    G.minRaise = bb;
    G.deck = deck.slice();
    G.board = [];
    G.result = null;
    G.runout = false;
    G.street = 'pre';
    for (let r = 0; r < 2; r++) {
      let i = G.sbSeat;
      for (let k = 0; k < eligible.length; k++) {
        G.seats[i].cards.push(G.deck.shift());
        i = nextIdx(G, i, inH);
      }
    }
    G.lastAction = `Hand ${G.handNo}: blinds ${sb}/${bb}`;
    G.turn++;
    G.toAct = nextIdx(G, G.bbSeat, canAct);
    if (eligible.length === 2) G.toAct = canAct(G.seats[G.sbSeat]) ? G.sbSeat : G.toAct;
    advance(G, G.bbSeat, true);
    return null;
  }

  function potTotal(G) { return G.seats.reduce((t, s) => t + s.committed, 0); }

  /* What the seat to act may do. Amounts for bet/raise are "raise to" totals for this street. */
  function legal(G, idx) {
    const s = G.seats[idx];
    if (!s || G.toAct !== idx || !canAct(s)) return null;
    const toCall = Math.max(0, G.curBet - s.bet);
    const maxTo = s.bet + s.stack;
    const others = G.seats.some((o, i) => i !== idx && canAct(o));
    const reopened = !s.acted || G.curBet - s.lastLevel >= G.minRaise;
    const canRaise = reopened && others && maxTo > G.curBet;
    const minTo = Math.min(G.curBet + G.minRaise, maxTo);
    const pot = potTotal(G);
    const potTo = f => Math.max(minTo, Math.min(maxTo, Math.floor(G.curBet + f * (pot + toCall))));
    return {
      toCall, callAmt: Math.min(toCall, s.stack), canCheck: toCall === 0, canRaise, isBet: G.curBet === 0,
      minTo, maxTo, pot, half: potTo(0.5), threeQ: potTo(0.75), potSize: potTo(1)
    };
  }

  function act(G, idx, a) {
    if (!['pre', 'flop', 'turn', 'river'].includes(G.street)) return 'No betting right now';
    if (G.toAct !== idx) return 'Not your turn';
    const s = G.seats[idx];
    const L = legal(G, idx);
    if (!L) return 'Not your turn';
    let type = a.type;
    let to = Math.floor(Number(a.amount));
    if (type === 'allin') {
      to = L.maxTo;
      if (to <= G.curBet) type = 'call';
      else type = 'raise';
      if (type === 'raise' && !L.canRaise) return 'You can only call or fold';
    }
    let label;
    if (type === 'fold') {
      s.folded = true;
      label = 'Fold';
    } else if (type === 'check') {
      if (L.toCall > 0) return `You need to call ${L.toCall} or fold`;
      label = 'Check';
    } else if (type === 'call') {
      if (L.toCall <= 0) return 'Nothing to call';
      const paid = put(G, s, L.toCall);
      label = s.allIn ? `All-in, calls ${paid}` : `Call ${paid}`;
    } else if (type === 'bet' || type === 'raise') {
      if (!L.canRaise) return 'You can only call or fold';
      if (!Number.isFinite(to)) return 'Enter an amount';
      if (to > L.maxTo) return `You only have ${L.maxTo}`;
      if (to <= G.curBet) return `Raise must be more than ${G.curBet}`;
      const allIn = to === L.maxTo;
      if (to < G.curBet + G.minRaise && !allIn) return `Minimum is ${G.curBet + G.minRaise}`;
      const wasBet = G.curBet === 0;
      const inc = to - G.curBet;
      if (inc >= G.minRaise) G.minRaise = inc;
      put(G, s, to - s.bet);
      G.curBet = to;
      label = (allIn ? 'All-in ' : wasBet ? 'Bet ' : 'Raise to ') + to;
    } else return 'Unknown action';
    s.acted = true;
    s.lastLevel = G.curBet;
    s.last = label;
    G.lastAction = `${s.name}: ${label}`;
    G.log.push(G.lastAction);
    if (G.log.length > 40) G.log.shift();
    G.turn++;
    advance(G, idx, false);
    return null;
  }

  function returnUncalled(G) {
    const inH = G.seats.filter(s => s.inHand);
    if (!inH.length) return;
    const max = Math.max(...inH.map(s => s.committed));
    const tops = inH.filter(s => s.committed === max);
    if (tops.length !== 1) return;
    const second = Math.max(0, ...inH.filter(s => s !== tops[0]).map(s => s.committed));
    const back = max - second;
    if (back > 0) {
      const s = tops[0];
      s.committed -= back;
      s.bet = Math.max(0, s.bet - back);
      s.stack += back;
      if (s.stack > 0) s.allIn = false;
      s.returned = back;
    }
  }

  /* Main pot and side pots from what each seat put in. Folded chips stay in the pots they reached. */
  function computePots(seats) {
    const inH = seats.map((s, i) => ({ s, i })).filter(x => x.s.inHand && x.s.committed > 0);
    const levels = [...new Set(inH.filter(x => !x.s.folded).map(x => x.s.committed))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const L of levels) {
      let amount = 0;
      for (const x of inH) amount += Math.max(0, Math.min(x.s.committed, L) - prev);
      const elig = inH.filter(x => !x.s.folded && x.s.committed >= L).map(x => x.i);
      const last = pots[pots.length - 1];
      if (last && last.elig.join() === elig.join()) last.amount += amount;
      else if (amount > 0) pots.push({ amount, elig });
      prev = L;
    }
    const extra = inH.reduce((t, x) => t + Math.max(0, x.s.committed - prev), 0);
    if (extra > 0 && pots.length) pots[pots.length - 1].amount += extra;
    return pots;
  }

  function dealStreet(G) {
    if (G.street === 'pre') { G.board.push(G.deck.shift(), G.deck.shift(), G.deck.shift()); G.street = 'flop'; }
    else if (G.street === 'flop') { G.board.push(G.deck.shift()); G.street = 'turn'; }
    else if (G.street === 'turn') { G.board.push(G.deck.shift()); G.street = 'river'; }
  }

  function advance(G, lastIdx, fromBlinds) {
    const liveSeats = G.seats.filter(live);
    if (liveSeats.length === 1) return awardUncontested(G, G.seats.indexOf(liveSeats[0]));
    const actors = G.seats.filter(canAct);
    let done;
    if (actors.length === 0) done = true;
    else if (actors.length === 1) done = actors[0].bet >= G.curBet; /* nobody left to bet against */
    else done = actors.every(s => s.acted && s.bet === G.curBet);
    if (!done) {
      if (!fromBlinds) G.toAct = nextIdx(G, lastIdx, s => canAct(s) && (!s.acted || s.bet < G.curBet));
      return;
    }
    /* betting round over */
    G.seats.forEach(s => { s.bet = 0; s.acted = false; s.lastLevel = 0; });
    G.curBet = 0;
    G.minRaise = G.bb;
    if (G.seats.filter(canAct).length <= 1) {
      G.runout = G.street !== 'river';
      while (G.street !== 'river') dealStreet(G);
      return showdown(G);
    }
    if (G.street === 'river') return showdown(G);
    dealStreet(G);
    G.seats.forEach(s => { if (canAct(s)) s.last = ''; });
    G.toAct = nextIdx(G, G.button, canAct);
  }

  function oddChipOrder(G, idxs) {
    const n = G.seats.length;
    return idxs.slice().sort((a, b) => ((a - G.button - 1 + n) % n) - ((b - G.button - 1 + n) % n));
  }

  function awardUncontested(G, w) {
    returnUncalled(G);
    const amount = potTotal(G);
    const s = G.seats[w];
    s.stack += amount;
    G.result = { uncontested: true, pots: [{ amount, winners: [w], hand: '' }], hands: {}, payouts: { [w]: amount } };
    G.lastAction = `${s.name} wins ${amount}`;
    finish(G);
  }

  function showdown(G) {
    const showAll = G.seats.some(s => live(s) && s.allIn); /* all-in and action complete: every hand is tabled */
    returnUncalled(G);
    const pots = computePots(G.seats);
    const hands = {};
    G.seats.forEach((s, i) => { if (live(s)) hands[i] = best(s.cards.concat(G.board)); });
    const payouts = {};
    const out = [];
    for (const p of pots) {
      const top = Math.max(...p.elig.map(i => hands[i].score));
      const winners = oddChipOrder(G, p.elig.filter(i => hands[i].score === top));
      const share = Math.floor(p.amount / winners.length);
      let rem = p.amount - share * winners.length;
      for (const w of winners) {
        const amt = share + (rem > 0 ? 1 : 0);
        if (rem > 0) rem--;
        G.seats[w].stack += amt;
        payouts[w] = (payouts[w] || 0) + amt;
      }
      out.push({ amount: p.amount, winners, hand: hands[winners[0]].name, elig: p.elig });
    }
    G.seats.forEach((s, i) => { if (live(s) && (showAll || payouts[i])) s.shown = true; });
    G.result = {
      uncontested: false, pots: out, payouts,
      hands: Object.fromEntries(Object.entries(hands).map(([i, h]) => [i, { name: h.name, cards: h.cards }]))
    };
    const w0 = out[0];
    G.lastAction = out.length === 1 && w0.winners.length === 1
      ? `${G.seats[w0.winners[0]].name} wins ${w0.amount} with ${w0.hand.charAt(0).toLowerCase() + w0.hand.slice(1)}`
      : 'Showdown';
    finish(G);
  }

  function finish(G) {
    G.street = 'done';
    G.toAct = -1;
    G.seats.forEach(s => { s.bet = 0; });
    G.turn++;
  }

  function reveal(G, idx) {
    const s = G.seats[idx];
    if (!s || G.street !== 'done' || !s.inHand) return 'Nothing to show';
    s.shown = true;
    G.turn++;
    return null;
  }

  /* Compact public view for the room. Hole cards appear only for seats that are shown. */
  function publicView(G, extra) {
    const L = G.toAct >= 0 ? legal(G, G.toAct) : null;
    const btw = between(G);
    const flag = s => (s.inHand ? 'h' : '') + (s.folded ? 'f' : '') + (s.allIn && !btw ? 'a' : '') + (s.away ? 'w' : '') + (s.remote ? 'r' : '') + (s.stack === 0 && (btw || !s.inHand) ? 'o' : '');
    const v = {
      h: G.handNo, st: G.street, b: G.board, bt: G.button, sb: G.sbSeat, bbS: G.bbSeat, ta: G.toAct, t: G.turn,
      cb: G.curBet, bl: [G.sb, G.bb], lv: G.level, pt: potTotal(G), la: G.lastAction.slice(0, 90), rb: G.cfg.rebuy ? 1 : 0, st0: G.cfg.stack,
      p: G.seats.map(s => [s.id, s.name, s.stack, s.bet, s.committed, flag(s), s.last.slice(0, 24), s.shown && s.cards.length ? s.cards : 0, s.buyins])
    };
    if (L) v.lg = [L.toCall, L.callAmt, L.canRaise ? 1 : 0, L.minTo, L.maxTo, L.half, L.threeQ, L.potSize, L.isBet ? 1 : 0];
    if (G.result) {
      v.r = {
        u: G.result.uncontested ? 1 : 0,
        p: G.result.pots.map(p => [p.amount, p.winners, p.hand.slice(0, 48)]),
        y: Object.entries(G.result.payouts).map(([i, a]) => [Number(i), a])
      };
    }
    return Object.assign(v, extra || {});
  }

  return {
    RANKS, SUITS, cardStr, parse, rankOf, suitOf, eval5, best, handName, scoreNum, shuffledDeck, blindsAt,
    newGame, addSeat, removeSeat, rebuy, setStack, paidOf, startHand, legal, act, computePots, potTotal, reveal, publicView, between
  };
})();
if (typeof module !== 'undefined') module.exports = Engine;
