/* Deckless client. Online tables talk to the server over a WebSocket (the server deals);
   pass-and-play runs the same table rules in this browser. */
{
  'use strict';
  const E = Engine;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => (Number.isFinite(Number(n)) ? Number(n) : 0).toLocaleString('en-US');
  const int = (n, d = 0) => (Number.isFinite(Number(n)) ? Math.floor(Number(n)) : d);
  const SUIT_CH = ['♠︎', '♥︎', '♦︎', '♣︎'];
  const SUIT_W = ['spades', 'hearts', 'diamonds', 'clubs'];
  const RANK_W = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'Jack', 'Queen', 'King', 'Ace'];
  const RANK_P = ['twos', 'threes', 'fours', 'fives', 'sixes', 'sevens', 'eights', 'nines', 'tens', 'jacks', 'queens', 'kings', 'aces'];
  const RANK_S = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } }
  };
  const cleanName = Table.cleanName, cleanCode = Table.cleanCode;
  const isCard = c => Number.isInteger(c) && c >= 0 && c < 52;

  const view = $('#view'), bar = $('#bar'), sheet = $('#sheet'), toastEl = $('#toast'), netbar = $('#netbar');
  const freshUi = () => ({ t: -1, open: false, amt: 0, foldArm: false, peek: false });
  const S = {
    mode: 'home', four: !!store.get('dk.four'), narrow: false, sheet: null, confirm: '',
    G: null, code: '', token: '', local: false, pendingCfg: null, on: new Set(), skew: 0, net: false,
    pl: null, ui: freshUi(), setup: null, chipsFor: null, priv: null
  };
  const now = () => Date.now() + (S.local ? 0 : S.skew);
  const onlineHost = () => !S.local && (S.mode === 'table' || S.mode === 'chips');

  /* ---------- connection to the server ---------- */
  const Net = (() => {
    let ws = null, timer = 0, backoff = 400, wanted = false;
    const url = () => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    function connect() {
      wanted = true;
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
      clearTimeout(timer);
      try { ws = new WebSocket(url()); } catch (e) { retry(); return; }
      ws.onopen = () => { backoff = 400; S.net = true; hello(); render(); };
      ws.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMessage(m); };
      ws.onclose = () => { ws = null; S.net = false; if (wanted) retry(); render(); };
    }
    function retry() { clearTimeout(timer); timer = setTimeout(connect, backoff); backoff = Math.min(8000, backoff * 2); }
    function send(m) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; } connect(); return false; }
    const open = () => !!ws && ws.readyState === 1;
    return { connect, send, open, wanted: () => wanted };
  })();
  /* (Re)attach this tab to its table whenever the socket opens. */
  function hello() {
    if (onlineHost()) {
      if (S.pendingCfg) Net.send({ t: 'host', cfg: S.pendingCfg });
      else if (S.code && S.token) Net.send({ t: 'rehost', code: S.code, token: S.token });
    } else if (S.mode === 'player' && S.pl) {
      Net.send({ t: 'join', code: S.pl.code, name: S.pl.name, token: S.pl.token || undefined });
    }
  }
  const attach = () => (Net.open() ? hello() : Net.connect());
  function onMessage(m) {
    if (Number.isFinite(m.now)) S.skew = m.now - Date.now();
    switch (m.t) {
      case 'hosted':
        if (!onlineHost()) return;
        S.pendingCfg = null; S.code = m.code; S.token = m.token; saveHost(); break;
      case 'joined':
        if (!S.pl) return;
        Object.assign(S.pl, { token: m.token, name: m.name, err: '' });
        store.set('dk.player', { code: S.pl.code, name: S.pl.name, token: m.token });
        break;
      case 'state':
        S.on = new Set(Array.isArray(m.on) ? m.on : []);
        if (m.role === 'host' && onlineHost() && m.code === S.code) { S.G = m.g; render(); }
        else if (m.role === 'player' && S.mode === 'player' && S.pl) playerState(m);
        break;
      case 'error': onError(m); break;
      case 'removed':
        if (S.pl) { S.pl.err = 'The host took you off this table.'; S.pl.view = null; store.del('dk.player'); render(); }
        break;
      case 'ended':
        if (onlineHost()) { store.del('dk.host'); Object.assign(S, { G: null, code: '', token: '', mode: 'home', sheet: null, priv: null, chipsFor: null }); toast('The table has ended.'); render(); }
        else if (S.pl) { S.pl.err = 'The host ended this table.'; S.pl.view = null; store.del('dk.player'); render(); }
        break;
    }
  }
  function onError(m) {
    if (m.during === 'host' && onlineHost()) { S.pendingCfg = null; S.mode = 'setup'; render(); const e = $('#formErr'); if (e) e.textContent = m.msg; return; }
    if (m.during === 'rehost') { store.del('dk.host'); if (onlineHost()) { Object.assign(S, { G: null, code: '', token: '', mode: 'home', sheet: null }); toast(m.msg); render(); } return; }
    if (m.during === 'join' && S.pl) { S.pl.err = String(m.msg || 'Could not join.'); S.pl.errCode = m.code; render(); return; }
    if (S.pl) S.pl.pending = -1;
    toast(String(m.msg || 'Something went wrong'));
    render();
  }

  /* ---------- small UI helpers ---------- */
  let toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
  }
  function cardHTML(c) {
    if (!isCard(c)) return '<span class="cd slot"></span>';
    const r = c >> 2, s = c & 3;
    return `<span class="cd s${s}" role="img" aria-label="${RANK_W[r]} of ${SUIT_W[s]}"><b>${RANK_S[r]}</b><i>${SUIT_CH[s]}</i><em>${SUIT_CH[s]}</em></span>`;
  }
  const backHTML = () => '<span class="cd back" aria-hidden="true"></span>';
  const boardHTML = b => [0, 1, 2, 3, 4].map(k => cardHTML(b[k])).join('');
  function strength(cards, board) {
    if (!cards || cards.length !== 2) return '';
    if (board.length >= 3) return E.best(cards.concat(board)).name;
    const [a, b] = cards.map(c => c >> 2).sort((x, y) => y - x);
    if (a === b) return `Pocket ${RANK_P[a]}`;
    return `${RANK_W[a]}-${RANK_W[b].toLowerCase()}${(cards[0] & 3) === (cards[1] & 3) ? ' suited' : ''}`;
  }

  /* ---------- the public view, used by the table and by phones ---------- */
  function seatOf(v, i) {
    const x = v.p[i];
    if (!x) return null;
    const f = String(x[5] || '');
    return {
      id: int(x[0]), name: cleanName(x[1]), stack: int(x[2]), bet: int(x[3]), committed: int(x[4]),
      inHand: f.includes('h'), folded: f.includes('f'), allIn: f.includes('a'), away: f.includes('w'), remote: f.includes('r'), out: f.includes('o'),
      last: String(x[6] || '').slice(0, 24), shown: Array.isArray(x[7]) ? x[7].filter(isCard).slice(0, 2) : null, buyins: int(x[8], 1)
    };
  }
  function cleanView(s) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.p)) return null;
    const v = {
      h: int(s.h), st: ['idle', 'pre', 'flop', 'turn', 'river', 'done'].includes(s.st) ? s.st : 'idle',
      b: Array.isArray(s.b) ? s.b.filter(isCard).slice(0, 5) : [], bt: int(s.bt, -1), sb: int(s.sb, -1), bbS: int(s.bbS, -1),
      ta: int(s.ta, -1), t: int(s.t), cb: int(s.cb), bl: Array.isArray(s.bl) ? [int(s.bl[0]), int(s.bl[1])] : [0, 0],
      lv: int(s.lv), pt: int(s.pt), la: String(s.la || '').slice(0, 90), rb: s.rb ? 1 : 0, st0: int(s.st0),
      p: s.p.slice(0, 10).filter(x => Array.isArray(x)), lk: s.lk ? 1 : 0, mx: int(s.mx, 10)
    };
    if (Array.isArray(s.lg) && s.lg.length >= 9) v.lg = s.lg.slice(0, 9).map(x => int(x));
    if (s.r && Array.isArray(s.r.p)) v.r = { u: s.r.u ? 1 : 0, p: s.r.p.filter(Array.isArray).map(p => [int(p[0]), Array.isArray(p[1]) ? p[1].map(x => int(x, -1)) : [], String(p[2] || '').slice(0, 48)]), y: Array.isArray(s.r.y) ? s.r.y.slice(0, 10) : [] };
    return v;
  }
  const hostView = () => E.publicView(S.G, { mx: S.G.cfg.maxSeats, lk: S.G.locked ? 1 : 0 });
  const online = s => !!(s && s.remote && S.on.has(s.id));
  function posTag(v, i) {
    if (!v.h || v.st === 'idle') return '';
    if (i === v.bt) return '<span class="tag d" title="Dealer button">D</span>';
    if (v.st !== 'done' && i === v.sb) return '<span class="tag" title="Small blind">SB</span>';
    if (v.st !== 'done' && i === v.bbS) return '<span class="tag" title="Big blind">BB</span>';
    return '';
  }
  function seatStatus(v, s) {
    if (s.out) return 'Out of chips';
    if (s.away) return 'Sitting out';
    if (v.st !== 'idle' && v.h && !s.inHand) return 'In next hand';
    if (s.folded) return 'Folded';
    if (s.allIn && v.st !== 'done') return 'All-in';
    if (v.st === 'done' && s.shown && v.b.length === 5) return strength(s.shown, v.b);
    return s.last;
  }
  function holeHTML(v, s) {
    if (s.shown && s.shown.length === 2) return s.shown.map(cardHTML).join('');
    if (s.inHand && !s.folded && v.st !== 'idle') return backHTML() + backHTML();
    return '';
  }
  const payout = (v, i) => { const y = v.r && Array.isArray(v.r.y) ? v.r.y.find(x => Array.isArray(x) && int(x[0], -1) === i) : null; return y ? int(y[1]) : 0; };
  function seatClass(v, i, s) {
    return [i === v.ta ? 'turn' : '', s.folded ? 'folded' : '', s.out ? 'out' : '', payout(v, i) ? 'win' : '', s.shown ? 'shown' : ''].join(' ');
  }
  function rowHTML(v, i, mine) {
    const s = seatOf(v, i);
    const dot = s.remote ? `<i class="dot ${online(s) ? 'on' : ''}"></i>` : '';
    const won = payout(v, i);
    const bet = s.bet > 0 ? `<span class="chip"></span>${fmt(s.bet)}` : won ? `+${fmt(won)}` : '';
    return `<li class="row ${seatClass(v, i, s)} ${mine === i ? 'mine' : ''}"><span>${posTag(v, i)}</span><span class="who"><b>${dot}${esc(s.name)}</b><small>${esc(seatStatus(v, s) || ' ')}</small></span><span class="hole">${holeHTML(v, s)}</span><span class="bt">${bet}</span><span class="sk">${fmt(s.stack)}</span></li>`;
  }
  function plateHTML(v, i) {
    const s = seatOf(v, i);
    const dot = s.remote ? `<i class="dot ${online(s) ? 'on' : ''}"></i>` : '';
    const won = payout(v, i);
    return `<div class="seat ${seatClass(v, i, s)}" data-i="${i}"><div class="hole">${holeHTML(v, s)}</div><p class="nm">${dot}${esc(s.name)}</p><p class="stk">${fmt(s.stack)}</p><p class="st">${esc(seatStatus(v, s) || ' ')}</p>${posTag(v, i)}${won ? `<span class="won">+${fmt(won)}</span>` : ''}</div>`;
  }
  function resultHTML(v) {
    if (!v.r) return '';
    const nm = i => esc(seatOf(v, i) ? seatOf(v, i).name : 'Someone');
    if (v.r.u) {
      const [amt, w] = v.r.p[0] || [0, []];
      return `<p class="res"><b>${nm(w[0])}</b> wins ${fmt(amt)}</p>`;
    }
    const multi = v.r.p.length > 1;
    return v.r.p.map(([amt, w, hand], k) => {
      const who = w.map(nm).join(' and ');
      const verb = w.length > 1 ? 'split' : 'wins';
      const label = multi ? (k ? `Side pot${v.r.p.length > 2 ? ' ' + k : ''}: ` : 'Main pot: ') : '';
      return `<p class="res">${label}<b>${who}</b> ${verb} ${fmt(amt)}<span>${esc(hand)}</span></p>`;
    }).join('');
  }
  function centerHTML(v, who) {
    if (!v.h || v.st === 'idle') {
      if (who === 'host' && !S.local) return `<div class="fc"><p class="fc-l">Table code</p><p class="code">${esc(S.code)}</p><p class="fc-s">On your phone open <b>${esc(location.host)}</b>, tap Join and enter the code.</p></div>`;
      if (who === 'host') return `<div class="fc"><p class="fc-l">Pass-and-play</p><p class="code" style="letter-spacing:0">${v.p.length} seated</p><p class="fc-s">Deal when everyone is sitting down.</p></div>`;
      return `<div class="fc"><div class="board">${boardHTML([])}</div><p class="la">Waiting for the first deal</p></div>`;
    }
    const line = v.st === 'done' ? resultHTML(v) : `<p class="la">${esc(v.la)}</p>`;
    return `<div class="fc"><div class="board">${boardHTML(v.b)}</div><p class="pot">Pot <b>${fmt(v.pt)}</b></p>${line}</div>`;
  }

  /* ---------- action panel (phones and pass-and-play) ---------- */
  function actsHTML(v, i, pending) {
    const lg = v.lg;
    if (!lg || v.ta !== i) return '';
    const [toCall, callAmt, canRaise, minTo, maxTo, half, threeQ, potSz, isBet] = lg;
    const s = seatOf(v, i);
    const u = S.ui;
    if (u.t !== v.t) Object.assign(u, { t: v.t, open: false, amt: minTo, foldArm: false });
    const amt = Math.max(minTo, Math.min(maxTo, int(u.amt, minTo)));
    if (!u.open) {
      const callLbl = toCall > 0 ? (callAmt >= s.stack ? `All-in ${fmt(callAmt)}` : `Call ${fmt(callAmt)}`) : 'Check';
      return `<div class="acts ${pending ? 'wait' : ''}"><button class="a-fold" data-do="fold">${u.foldArm ? 'Fold anyway?' : 'Fold'}</button><button class="a-call" data-do="${toCall > 0 ? 'call' : 'check'}">${callLbl}</button><button class="a-raise" data-do="raiseOpen" ${canRaise ? '' : 'disabled'}>${isBet ? 'Bet' : 'Raise'}</button></div>`;
    }
    const quick = [['Min', minTo], ['½ pot', half], ['¾ pot', threeQ], ['Pot', potSz], ['All-in', maxTo]];
    const step = Math.max(1, v.bl[0] || 1);
    return `<div class="acts open ${pending ? 'wait' : ''}"><div class="quick">${quick.map(([l, x]) => `<button data-do="quick" data-x="${x}" class="${x === amt ? 'on' : ''}">${l}<small>${fmt(x)}</small></button>`).join('')}</div>
<div class="amt"><input type="range" id="amtR" min="${minTo}" max="${maxTo}" step="${step}" value="${amt}" aria-label="${isBet ? 'Bet' : 'Raise to'} amount"><input type="number" id="amtN" inputmode="numeric" min="${minTo}" max="${maxTo}" value="${amt}" aria-label="Amount"></div>
<div class="row2"><button class="a-fold" data-do="raiseClose">Back</button><button class="a-raise" data-do="raiseGo" id="raiseGo">${raiseLabel(amt, maxTo, isBet)}</button></div></div>`;
  }
  const raiseLabel = (amt, maxTo, isBet) => (amt >= maxTo ? `All-in ${fmt(maxTo)}` : `${isBet ? 'Bet' : 'Raise to'} ${fmt(amt)}`);
  function handHTML(cards, board) {
    const peek = S.ui.peek;
    return `<div class="handwrap"><button class="hand ${peek ? 'peek' : ''}" id="hand" aria-label="Hold to look at your cards"><span class="hc">${backHTML()}${cardHTML(cards[0])}</span><span class="hc">${backHTML()}${cardHTML(cards[1])}</span></button><p class="strength" id="strength">${peek ? esc(strength(cards, board)) : '<span class="note">Hold to look, or tap for a quick peek</span>'}</p></div>`;
  }

  /* ---------- rendering ---------- */
  function keepInputs(fn) {
    const a = document.activeElement;
    const keep = {};
    document.querySelectorAll('#view input[id], #sheet input[id]').forEach(el => { if (el.id !== 'amtR' && el.id !== 'amtN' && el.type !== 'checkbox') keep[el.id] = el.value; });
    const focusId = a && a.id && a.id !== 'amtR' ? a.id : '';
    fn();
    Object.entries(keep).forEach(([id, val]) => { const el = document.getElementById(id); if (el && !el.dataset.fixed) el.value = val; });
    if (focusId) { const el = document.getElementById(focusId); if (el && el !== document.activeElement) el.focus({ preventScroll: true }); }
  }
  function render() {
    document.body.classList.toggle('four', S.four);
    renderNet();
    if (S.mode === 'chips') { renderBar(); Chips.mount(view, chipOpts()); renderSheet(); return; }
    Chips.unmount();
    keepInputs(() => {
      renderBar();
      if (S.mode === 'home') view.innerHTML = homeHTML();
      else if (S.mode === 'setup') view.innerHTML = setupHTML();
      else if (S.mode === 'join') view.innerHTML = joinHTML();
      else if (S.mode === 'table') view.innerHTML = S.G ? tableHTML() : openingHTML();
      else if (S.mode === 'player') view.innerHTML = playerHTML();
      renderSheet();
    });
    layoutRing();
  }
  function renderNet() {
    const needNet = onlineHost() || S.mode === 'player';
    const down = needNet && !S.net && Net.wanted();
    netbar.hidden = !down;
    if (down) netbar.textContent = 'Reconnecting to the server…';
  }
  const MARK = '<svg viewBox="0 0 26 26" aria-hidden="true"><rect x="3" y="5" width="12" height="17" rx="2" transform="rotate(-12 9 13)" fill="#0a7d6c"/><rect x="10" y="4" width="12" height="17" rx="2" transform="rotate(10 16 12)" fill="#fbf6ea" stroke="#7a1328" stroke-width="1.5"/><circle cx="16" cy="12.5" r="2.6" fill="#7a1328"/></svg>';
  function renderBar() {
    let ctx = '';
    const liveTag = code => `<span class="live"><i class="dot ${S.net ? 'on' : ''}"></i>Table <b>${esc(code)}</b></span>`;
    if (S.mode === 'table' && S.G) {
      const G = S.G;
      const blinds = E.between(G) ? E.blindsAt(G.cfg, clockLevel(G).level) : { sb: G.sb, bb: G.bb };
      ctx = `${S.local ? '' : liveTag(S.code)}<span>Blinds <b>${fmt(blinds.sb)}/${fmt(blinds.bb)}</b></span>${G.cfg.levelMin ? `<span id="clock">${clockText(G)}</span>` : ''}`;
    } else if (S.mode === 'chips' && S.G && !S.local) {
      ctx = liveTag(S.code);
    } else if (S.mode === 'player' && S.pl) {
      const v = S.pl.view;
      ctx = `${liveTag(S.pl.code)}${v ? `<span>Blinds <b>${fmt(v.bl[0])}/${fmt(v.bl[1])}</b></span>` : ''}`;
    }
    bar.innerHTML = `<button class="brand" data-do="home" aria-label="Deckless home">${MARK}Deckless</button><div class="ctx">${ctx}</div>`;
  }

  /* ---------- home, setup, join ---------- */
  function homeHTML() {
    const saved = store.get('dk.host');
    const pl = store.get('dk.player');
    const resume = [];
    if (saved && saved.local && saved.G && saved.G.seats) resume.push(`<button class="btn pri" data-do="resumeHost">Resume pass-and-play · hand ${fmt(saved.G.handNo)}</button>`);
    else if (saved && saved.code && saved.token) resume.push(`<button class="btn pri" data-do="resumeHost">Resume table ${esc(saved.code)}</button>`);
    if (pl && pl.code && pl.name) resume.push(`<button class="btn" data-do="rejoin">Rejoin ${esc(pl.code)} as ${esc(cleanName(pl.name))}</button>`);
    return `<section class="hero"><div><h1>Deckless</h1><p>Texas Hold'em at the kitchen table. Phones are the cards, this page keeps the chips.</p></div>
<div class="fan" aria-hidden="true">${cardHTML(51)}${cardHTML(46)}<div class="stack"><i></i><i></i><i></i><i></i><i></i></div></div></section>
${resume.length ? `<div class="resume">${resume.join('')}</div>` : ''}
<div class="choices">
<button class="choice pri" data-do="host"><strong>Host a table</strong><span>This device goes in the middle and shows the board. The server shuffles and deals.</span></button>
<button class="choice" data-do="join"><strong>Join a table</strong><span>Your phone holds your two cards and your chips.</span></button>
<button class="choice" data-do="local"><strong>Pass-and-play</strong><span>One device, passed to whoever is acting.</span></button>
<button class="choice" data-do="chips"><strong>Count chips</strong><span>Photograph a pile of real chips and get the total, or tap the counts in.</span></button>
</div>
<details class="help"><summary>How a game works</summary><ol>
<li>Put one laptop, tablet or phone in the middle and tap Host a table. It shows a four-letter code.</li>
<li>Everyone else opens this same site on their phone, taps Join and types the code and a name.</li>
<li>Your two cards arrive on your phone face down. Hold them to look. When it is your turn, fold, call or raise from your phone.</li>
<li>The table moves the chips, builds side pots, reads the winning hand and passes the button. Tap Deal next hand to keep going.</li></ol>
<p>The server is the dealer. It shuffles, keeps the deck, and sends each phone only its own two cards. The table in the middle never sees anyone's cards until they're shown at showdown. If someone's phone drops, the host can act for them from the table without seeing their hand.</p>
<p>Playing with real chips too? Count chips turns a photo of a pile into a total. At a table, open Table and tap Count chips beside a player to use a counted pile as their stack, or as their rebuy once they're out.</p>
<p>No-limit Texas Hold'em: full-raise rules, short all-ins that don't reopen betting, side pots, split pots with the odd chip left of the button, heads-up blinds, rebuys and optional blind levels.</p></details>`;
  }
  function setupHTML() {
    const st = S.setup;
    const presets = [[1000, 5, 10], [2000, 10, 20], [500, 5, 10], [10000, 50, 100]];
    const names = st.local ? `<div class="field"><span class="lbl">Players, in seat order</span><div class="names">${st.names.map((n, k) => `<input id="nm${k}" maxlength="12" autocomplete="off" placeholder="Player ${k + 1}" value="${esc(n)}" data-k="${k}">`).join('')}</div>${st.names.length < 10 ? '<button type="button" class="btn sm" data-do="moreNames" style="justify-self:start">Add another player</button>' : ''}</div>` : '';
    return `<form class="form" data-form="open"><h2>${st.local ? 'Pass-and-play' : 'Host a table'}</h2>
<div class="field"><span class="lbl">Quick setup</span><div class="chips">${presets.map(([a, b, c]) => `<button type="button" data-do="preset" data-p="${a},${b},${c}" class="${st.stack == a && st.sb == b && st.bb == c ? 'on' : ''}">${fmt(a)} chips · ${b}/${c}</button>`).join('')}</div></div>
<div class="field"><label for="fStack">Starting stack</label><input id="fStack" type="number" inputmode="numeric" min="1" value="${st.stack}"></div>
<div class="two"><div class="field"><label for="fSb">Small blind</label><input id="fSb" type="number" inputmode="numeric" min="1" value="${st.sb}"></div><div class="field"><label for="fBb">Big blind</label><input id="fBb" type="number" inputmode="numeric" min="1" value="${st.bb}"></div></div>
<div class="two"><div class="field"><label for="fLvl">Blinds go up every</label><select id="fLvl">${[[0, 'Never'], [10, '10 minutes'], [15, '15 minutes'], [20, '20 minutes'], [30, '30 minutes']].map(([m, l]) => `<option value="${m}" ${st.lvl == m ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
${st.local ? '' : `<div class="field"><label for="fMax">Most players</label><select id="fMax">${[2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<option ${st.max == n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>`}</div>
<label class="check"><input type="checkbox" id="fRebuy" ${st.rebuy ? 'checked' : ''}>Allow rebuys for the starting stack</label>
${names}
<p class="err" id="formErr"></p>
<div style="display:flex;gap:10px"><button type="button" class="btn" data-do="home">Back</button><button class="btn pri big">${st.local ? 'Seat players' : 'Open table'}</button></div></form>`;
  }
  function joinHTML() {
    const pl = store.get('dk.player') || {};
    const code = S.joinCode || cleanCode(pl.code);
    return `<form class="form" data-form="join"><h2>Join a table</h2>
<div class="field"><label for="jCode">Table code</label><input id="jCode" class="codein" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(code)}" placeholder="ABCD"></div>
<div class="field"><label for="jName">Your name at the table</label><input id="jName" maxlength="12" autocomplete="nickname" value="${esc(cleanName(pl.name))}" placeholder="Sam"></div>
<p class="err" id="formErr"></p>
<div style="display:flex;gap:10px"><button type="button" class="btn" data-do="home">Back</button><button class="btn pri big">Join table</button></div>
<p class="note">Ask the host for the code shown in the middle of their table.</p></form>`;
  }
  const openingHTML = () => `<div class="felt-band"><div class="fc"><p class="fc-l">Opening a table</p><p class="code">····</p><p class="fc-s">${S.net ? 'Asking the server for a code…' : 'Connecting to the server…'}</p></div></div>`;

  /* ---------- host table ---------- */
  function tableHTML() {
    const G = S.G;
    const v = hostView();
    let body;
    if (S.narrow) {
      body = `<section class="tvn"><div class="felt-band">${centerHTML(v, 'host')}</div>${v.p.length ? `<ol class="rows">${v.p.map((_, i) => rowHTML(v, i, -1)).join('')}</ol>` : '<p class="turnline">Nobody seated yet.</p>'}</section>`;
    } else {
      const bets = v.p.map((_, i) => { const s = seatOf(v, i); return s.bet > 0 ? `<span class="bet" data-i="${i}">${fmt(s.bet)}</span>` : ''; }).join('');
      body = `<section class="tv"><div class="ring" id="ring"><div class="rail"><div class="felt">${centerHTML(v, 'host')}</div></div>${v.p.map((_, i) => plateHTML(v, i)).join('')}${bets}</div></section>`;
    }
    return `${body}${dockHTML(G)}`;
  }
  function dockHTML(G) {
    let main = '', side = '';
    if (E.between(G)) {
      const ready = G.seats.filter(s => s.stack > 0 && !s.away).length;
      main = ready >= 2
        ? `<button class="btn pri big" data-do="deal">${G.handNo ? 'Deal next hand' : 'Deal first hand'}</button>`
        : `<p class="hint">${G.seats.length < 2 ? (S.local ? 'Add players from the table menu.' : 'Waiting for players to join…') : 'Two players need chips to deal.'}</p>`;
      if (!S.local && G.handNo === 0) side = '<button class="btn" data-do="addLocalOpen">Add a player here</button>';
    } else {
      const s = G.seats[G.toAct];
      if (s && !s.remote) main = `<button class="btn pri big" data-do="openSeat" data-i="${G.toAct}">${esc(s.name)} to act · open hand</button>`;
      else if (s) {
        main = `<p class="hint">Waiting for <b>${esc(s.name)}</b>${S.on.has(s.id) ? '' : ' · not connected'}</p>`;
        side = `<button class="btn" data-do="actFor" data-i="${G.toAct}">Act for ${esc(s.name)}</button>`;
      }
    }
    return `<div class="dock">${main}${side}<button class="btn" data-do="menu">Table</button></div>`;
  }
  function layoutRing() {
    const ring = $('#ring');
    if (!ring) return;
    const W = ring.clientWidth, H = ring.clientHeight;
    ring.style.setProperty('--cw', Math.round(Math.max(34, Math.min(66, W * 0.062))) + 'px');
    const plates = ring.querySelectorAll('.seat');
    const n = plates.length;
    if (!n) return;
    const pw = plates[0].offsetWidth, ph = plates[0].offsetHeight;
    const rx = W / 2 - pw / 2 - 2, ry = H / 2 - ph / 2 - 2;
    const ang = i => Math.PI / 2 + (i * 2 * Math.PI) / n;
    plates.forEach(el => { const a = ang(+el.dataset.i); el.style.left = `${W / 2 + rx * Math.cos(a)}px`; el.style.top = `${H / 2 + ry * Math.sin(a)}px`; });
    ring.querySelectorAll('.bet').forEach(el => { const a = ang(+el.dataset.i); el.style.left = `${W / 2 + rx * 0.64 * Math.cos(a)}px`; el.style.top = `${H / 2 + ry * 0.58 * Math.sin(a)}px`; });
  }

  /* ---------- blind clock ---------- */
  const clockLevel = G => Table.clockLevel(G, now());
  function clockText(G) {
    if (!G.clock) return `Levels every <b>${G.cfg.levelMin}m</b>`;
    const { left } = clockLevel(G);
    const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    return `${G.clock.pausedAt ? 'Paused' : 'Up in'} <b>${m}:${String(s).padStart(2, '0')}</b>`;
  }
  setInterval(() => { const el = $('#clock'); if (el && S.G) el.innerHTML = clockText(S.G); }, 1000);

  /* ---------- sheets ---------- */
  function renderSheet() {
    if (S.sheet === 'priv' && (!S.G || !S.priv || S.G.toAct !== S.priv.i)) { S.sheet = null; S.priv = null; }
    if (S.sheet === 'menu' && !S.G) S.sheet = null;
    if (!S.sheet) { sheet.hidden = true; sheet.className = 'sheet'; sheet.innerHTML = ''; return; }
    sheet.hidden = false;
    if (S.sheet === 'menu') { sheet.className = 'sheet'; sheet.innerHTML = menuHTML(); }
    else if (S.sheet === 'priv') { sheet.className = 'sheet full'; sheet.innerHTML = privHTML(); }
  }
  function menuHTML() {
    const G = S.G;
    const lvl = clockLevel(G);
    const bl = E.blindsAt(G.cfg, lvl.level);
    const btw = E.between(G);
    const plist = G.seats.map((s, i) => {
      const where = s.remote ? (S.on.has(s.id) ? 'phone, connected' : 'phone, not connected') : 'this device';
      const free = btw || !s.inHand;
      const canShow = G.street === 'done' && s.inHand && !s.shown && !s.remote;
      return `<li><span class="who"><b>${s.remote ? `<i class="dot ${S.on.has(s.id) ? 'on' : ''}"></i>` : ''}${esc(s.name)}</b><small>${fmt(s.stack)} chips · ${where}${s.buyins > 1 ? ` · ${s.buyins - 1} rebuy${s.buyins > 2 ? 's' : ''}` : ''}</small></span>
${s.stack === 0 && G.cfg.rebuy && free ? `<button class="btn sm" data-do="rebuy" data-i="${i}">Rebuy</button>` : ''}
${canShow ? `<button class="btn sm" data-do="showSeat" data-i="${i}">Show cards</button>` : ''}
<button class="btn sm" data-do="countFor" data-i="${i}" ${free ? '' : 'disabled'}>Count chips</button>
<button class="btn sm" data-do="away" data-i="${i}">${s.away ? 'Deal in' : 'Sit out'}</button>
<button class="btn sm danger" data-do="remove" data-i="${i}" ${free ? '' : 'disabled'}>${S.confirm === 'rm' + s.id ? 'Remove?' : 'Remove'}</button></li>`;
    }).join('');
    const stand = G.seats.map(s => [s.name, s.buyins, s.stack + (btw ? 0 : s.committed), s.stack + (btw ? 0 : s.committed) - E.paidOf(G, s)]).sort((a, b) => b[3] - a[3]);
    return `<div class="panel" role="dialog" aria-label="Table menu"><header><h2>Table</h2><button class="btn" data-do="closeSheet">Done</button></header>
${S.local ? '' : `<div class="codebox"><strong>${esc(S.code)}</strong><span class="note">${S.net ? `Live. Players join with this code at ${esc(location.host)}.` : 'Reconnecting to the server…'}</span></div>`}
<h3>Players</h3><ul class="plist">${plist || '<li><span class="note">Nobody seated yet.</span></li>'}</ul>
<form class="addf" data-form="addSeat"><input id="addName" maxlength="12" autocomplete="off" placeholder="Player on this device" aria-label="Name of a player using this device"><button class="btn">Add</button></form>
<h3>Blinds</h3><p>${G.cfg.levelMin ? `Level ${lvl.level + 1}, ${fmt(bl.sb)}/${fmt(bl.bb)}. Goes up every ${G.cfg.levelMin} minutes${G.clock ? '' : ' once the first hand is dealt'}.` : `${fmt(bl.sb)}/${fmt(bl.bb)}. Blinds stay put unless you change them.`} Changes apply from the next hand.</p>
<div class="chips" style="margin-top:8px"><button data-do="lvlDown" ${lvl.level ? '' : 'disabled'}>Lower blinds</button><button data-do="lvlUp">Raise blinds</button>${G.cfg.levelMin && G.clock ? `<button data-do="pause">${G.clock.pausedAt ? 'Resume clock' : 'Pause clock'}</button>` : ''}</div>
<h3>Options</h3>
<label class="check"><input type="checkbox" data-do="optRebuy" ${G.cfg.rebuy ? 'checked' : ''}>Allow rebuys</label>
${S.local ? '' : `<label class="check"><input type="checkbox" data-do="optLock" ${G.locked ? 'checked' : ''}>Lock the table to new players</label>`}
<label class="check"><input type="checkbox" data-do="optFour" ${S.four ? 'checked' : ''}>Four-colour deck (blue diamonds, green clubs)</label>
<h3>Standings</h3><div class="scroll"><table class="stand"><thead><tr><th>Player</th><th>Buy-ins</th><th>Chips</th><th>Net</th></tr></thead><tbody>${stand.map(([n, b, c, net]) => `<tr><td>${esc(n)}</td><td>${b}</td><td>${fmt(c)}</td><td class="${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}">${net > 0 ? '+' : ''}${fmt(net)}</td></tr>`).join('')}</tbody></table></div>
<h3>About this table</h3><p class="note">${S.local ? 'Pass-and-play runs on this device only. Hand it to whoever is acting.' : 'The server deals. This screen only gets the cards of players seated on this device; each phone gets only its own two cards. If a phone drops, use Act for on the table.'}</p>
<div style="margin-top:20px"><button class="btn danger" data-do="endTable">${S.confirm === 'end' ? 'Tap again to end the table' : 'End table'}</button></div></div>`;
  }
  function privHTML() {
    const G = S.G, p = S.priv;
    const s = G.seats[p.i];
    if (p.stage === 'cover') {
      return `<div class="panel"><div class="cover"><p>Pass the device to</p><p class="cv-n">${esc(s.name)}</p><button class="btn pri big" data-do="privShow" style="flex:none;min-width:260px">I'm ${esc(s.name)}, show my hand</button><button class="btn ghost" data-do="privClose">Back to table</button></div></div>`;
    }
    const v = hostView();
    const L = E.legal(G, p.i);
    const cards = s.cards && s.cards.length === 2 ? s.cards : null;
    return `<div class="panel"><div class="priv"><header><p>${p.actFor ? 'Acting for' : 'Your turn,'} <b>${esc(s.name)}</b></p><button class="btn sm" data-do="privClose">Back to table</button></header>
<div class="felt-band">${centerHTML(v, 'pv')}</div>
${p.actFor || !cards ? '<p class="turnline">Cards stay hidden while you act for a phone player.</p>' : handHTML(cards, G.board)}
<div class="me"><span class="nm">${esc(s.name)}</span><span>Stack<b>${fmt(s.stack)}</b></span>${L && L.toCall ? `<span>To call<b>${fmt(L.toCall)}</b></span>` : ''}</div>
<div style="flex:1"></div>${actsHTML(v, p.i, false)}</div></div>`;
  }

  /* ---------- player phone ---------- */
  function playerHTML() {
    const P = S.pl;
    const v = P.view;
    const foot = `<div class="foot"><button class="btn sm" data-do="optFourBtn">${S.four ? 'Two-colour deck' : 'Four-colour deck'}</button><button class="btn sm" data-do="leave">Leave table</button></div>`;
    if (P.err) return `<div class="form"><h2>Can't join that table</h2><p>${esc(P.err)}</p><div style="display:flex;gap:10px"><button class="btn pri" data-do="join">Try again</button><button class="btn" data-do="home">Home</button></div></div>`;
    if (!v) {
      const slow = Date.now() - P.since > 6000;
      return `<div class="felt-band"><div class="fc"><p class="fc-l">Looking for table</p><p class="code">${esc(P.code)}</p><p class="fc-s">${slow ? 'Still connecting. Check your connection, or that the host has the table open.' : 'Connecting…'}</p></div></div>${foot}`;
    }
    const i = P.seat;
    if (i < 0) return `<div class="felt-band">${centerHTML(v, 'pl')}</div><p class="turnline">Taking your seat…</p>${foot}`;
    const s = seatOf(v, i);
    const myTurn = v.ta === i && v.st !== 'done';
    let hand;
    if (s.inHand && v.st !== 'idle' && !s.folded) hand = P.cards ? handHTML(P.cards, v.b) : '<p class="turnline">Getting your cards…</p>';
    else if (s.inHand && s.folded && P.cards) hand = `<div class="handwrap" style="opacity:.55">${handHTML(P.cards, v.b).replace('class="handwrap"', 'class=""')}</div><p class="turnline" style="padding-top:0">You folded</p>`;
    else if (s.out) hand = `<p class="turnline">You're out of chips.${v.rb ? ' Rebuy to play the next hand.' : ''}</p>`;
    else if (v.st === 'idle' || !v.h) hand = '<p class="turnline">You\'re in. Waiting for the host to deal.</p>';
    else hand = '<p class="turnline">You\'re in. You\'ll be dealt the next hand.</p>';
    const extra = [];
    if (v.st === 'done' && s.inHand && !s.shown && P.cards) extra.push(`<button class="btn" data-do="showMine" ${P.showReq === v.h ? 'disabled' : ''}>${P.showReq === v.h ? 'Showing…' : 'Show my cards to the table'}</button>`);
    if (s.out && v.rb) extra.push(`<button class="btn pri" data-do="rebuyMe" ${P.rbReq === v.h ? 'disabled' : ''}>${P.rbReq === v.h ? 'Rebuy requested' : `Rebuy for ${fmt(v.st0)}`}</button>`);
    const pending = P.pending === v.t;
    const status = myTurn ? '' : v.st === 'done' ? '<p class="turnline">Hand over. The host deals the next one.</p>' : v.ta >= 0 && seatOf(v, v.ta) ? `<p class="turnline"><b>${esc(seatOf(v, v.ta).name)}</b> to act</p>` : '';
    return `<section class="pv"><div class="felt-band">${centerHTML(v, 'pl')}</div>${hand}
<div class="me"><span class="nm">${esc(s.name)}</span><span>Stack<b>${fmt(s.stack)}</b></span>${s.bet ? `<span>Bet<b>${fmt(s.bet)}</b></span>` : ''}${myTurn && v.lg && v.lg[0] ? `<span>To call<b>${fmt(v.lg[0])}</b></span>` : ''}</div>
${extra.length ? `<div class="extra">${extra.join('')}</div>` : ''}${status}
<div class="rows-h"><span>At the table</span><span>Bet · Stack</span></div><ol class="rows">${v.p.map((_, k) => rowHTML(v, k, i)).join('')}</ol>${foot}
<div style="flex:1"></div>${myTurn ? actsHTML(v, i, pending) : ''}</section>`;
  }
  function playerState(m) {
    const P = S.pl;
    const v = cleanView(m.v);
    if (!v) return;
    const prevMine = P.view && P.seat >= 0 && P.view.ta === P.seat && P.view.st !== 'done';
    P.view = v;
    P.err = '';
    const me = m.me && typeof m.me === 'object' ? m.me : null;
    P.seat = me ? v.p.findIndex(x => int(x[0]) === int(me.id)) : -1;
    P.cards = me && Array.isArray(me.cards) && me.cards.length === 2 && me.cards.every(isCard) ? me.cards : null;
    if (P.pending !== v.t) P.pending = -1;
    if (P.seat >= 0 && v.ta === P.seat && v.st !== 'done' && !prevMine) { try { navigator.vibrate && navigator.vibrate(60); } catch (e) { /* not allowed */ } }
    render();
  }

  /* ---------- host: commands go to the server, or run here in pass-and-play ---------- */
  function saveHost() {
    if (S.local && S.G) store.set('dk.host', { local: true, G: S.G, at: Date.now() });
    else if (!S.local && S.code && S.token) store.set('dk.host', { code: S.code, token: S.token, at: Date.now() });
  }
  function cmd(c) {
    if (S.local) {
      const err = Table.command(S.G, c, { now: Date.now() });
      if (err) { toast(err); return false; }
      saveHost(); render();
      return true;
    }
    if (!Net.send(Object.assign({ t: 'cmd' }, c))) { toast('Reconnecting to the server…'); return false; }
    return true;
  }
  const seatCmd = (c, i, extra) => { const s = S.G && S.G.seats[i]; return s ? cmd(Object.assign({ c, seat: s.id }, extra || {})) : false; };
  function startHost(cfg, names, local) {
    S.errs = null; S.sheet = null; S.priv = null; S.chipsFor = null;
    if (local) {
      S.G = E.newGame(cfg);
      names.forEach(n => E.addSeat(S.G, n, { remote: false }));
      Object.assign(S, { local: true, code: '', token: '', pendingCfg: null, mode: 'table' });
      saveHost(); render();
      return;
    }
    Object.assign(S, { G: null, local: false, code: '', token: '', pendingCfg: cfg, mode: 'table' });
    render();
    attach();
  }
  function resumeHost(saved) {
    if (!saved) return;
    S.sheet = null; S.priv = null; S.chipsFor = null;
    if (saved.local && saved.G && Array.isArray(saved.G.seats)) {
      Object.assign(S, { G: saved.G, local: true, code: '', token: '', mode: 'table' });
      render();
      return;
    }
    if (!saved.code || !saved.token) return;
    Object.assign(S, { G: null, local: false, code: saved.code, token: saved.token, pendingCfg: null, mode: 'table' });
    render();
    attach();
  }
  function hostAct(i, a) {
    const ok = seatCmd('act', i, { type: a.type, amount: a.amount });
    if (!ok) return;
    S.priv = null; S.sheet = null; S.ui = freshUi();
    render();
  }
  function leaveHost() {
    if (!S.local) Net.send({ t: 'leave' });
    Object.assign(S, { G: null, mode: 'home', sheet: null, priv: null, chipsFor: null, pendingCfg: null });
  }
  function endTable() {
    if (S.local) store.del('dk.host');
    else { Net.send({ t: 'cmd', c: 'end' }); store.del('dk.host'); }
    Object.assign(S, { G: null, code: '', token: '', mode: 'home', sheet: null, priv: null, confirm: '', chipsFor: null });
    render();
  }

  /* ---------- player: joining and acting ---------- */
  function joinTable(code, name, token) {
    S.pl = { code, name, token: token || '', view: null, seat: -1, cards: null, pending: -1, showReq: -1, rbReq: -1, err: '', since: Date.now() };
    S.ui = freshUi();
    store.set('dk.player', { code, name, token: token || '' });
    S.mode = 'player';
    render();
    attach();
    setTimeout(() => { if (S.pl && !S.pl.view && S.mode === 'player') render(); }, 6500);
  }
  function sendAction(a) {
    const P = S.pl, v = P.view;
    if (!v || v.ta !== P.seat) return;
    P.pending = v.t;
    if (!Net.send({ t: 'cmd', c: 'act', type: a.type, amount: int(a.amount), turn: v.t })) { P.pending = -1; toast('Reconnecting to the server…'); }
    S.ui.open = false;
    render();
  }
  function leavePlayer() {
    if (S.pl) Net.send({ t: 'leave' });
    S.pl = null;
  }

  /* ---------- chip counter: on its own, or counting a pile for one seat ---------- */
  function chipOpts() {
    const G = S.G;
    const i = G && S.chipsFor != null ? G.seats.findIndex(s => s.id === S.chipsFor) : -1;
    const offNote = 'Photo counting is off on this server. Count by hand below.';
    if (i < 0) return { offNote };
    const s = G.seats[i];
    return { offNote, target: { id: s.id, name: s.name, stack: s.stack, rebuy: s.stack === 0 && G.handNo > 0 }, onBack: backToTable, onUse: useCount };
  }
  function backToTable() { S.chipsFor = null; S.mode = 'table'; S.sheet = 'menu'; render(); }
  function useCount(amount) {
    const G = S.G;
    const s = G ? G.seats.find(x => x.id === S.chipsFor) : null;
    if (!s) { toast('That player has left the table.'); return false; }
    const rebuy = s.stack === 0 && G.handNo > 0;
    const name = s.name;
    const id = s.id;
    S.chipsFor = null; S.mode = 'table'; S.sheet = 'menu';
    if (!cmd({ c: 'setStack', seat: id, amount })) { render(); return false; }
    if (S.local) toast(rebuy ? `${name} rebought for ${fmt(amount)}` : `${name} now has ${fmt(amount)}`);
    render();
    return true;
  }
  /* Photos go to this server, which asks Claude. */
  const apiBackend = {
    async ready() {
      try { const r = await fetch('/api/config'); const j = await r.json(); return j && j.chipCount ? 'on' : 'off'; } catch (e) { return 'off'; }
    },
    async count(blob, chips) {
      const image = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(new Error('read')); fr.readAsDataURL(blob); });
      let r;
      try { r = await fetch('/api/count-chips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image, chips }) }); } catch (e) { throw { code: 'network' }; }
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.result) return j.result;
      if (r.status === 429) throw { code: 'rate_limited' };
      if (r.status === 503) throw { code: 'not_granted' };
      if (r.status === 413) throw { code: 'too_big' };
      if (r.status === 422) return null;
      throw { code: j.code || 'error' };
    }
  };

  /* ---------- events ---------- */
  function readSetup() {
    const st = S.setup;
    const n = id => int($('#' + id)?.value, 0);
    st.stack = n('fStack'); st.sb = n('fSb'); st.bb = n('fBb'); st.lvl = n('fLvl');
    if ($('#fMax')) st.max = n('fMax');
    st.rebuy = !!$('#fRebuy')?.checked;
    if (st.local) st.names = st.names.map((_, k) => $('#nm' + k)?.value ?? '');
  }
  function doAction(type, amount) {
    if (S.mode === 'player') sendAction({ type, amount });
    else if (S.priv) hostAct(S.priv.i, { type, amount });
  }
  function currentView() { return S.mode === 'player' ? S.pl && S.pl.view : S.G ? hostView() : null; }

  document.addEventListener('click', ev => {
    const el = ev.target.closest('[data-do]');
    if (!el || el.disabled) return;
    if (el.tagName === 'INPUT') return;
    const d = el.dataset.do, i = int(el.dataset.i, -1);
    if (d !== 'remove' && d !== 'endTable' && d !== 'home') S.confirm = '';
    switch (d) {
      case 'home': {
        const atTable = ((S.mode === 'table' || S.mode === 'chips') && (S.G || S.pendingCfg)) || (S.mode === 'player' && S.pl && S.pl.view);
        if (atTable && S.confirm !== 'home') { S.confirm = 'home'; toast('Tap Deckless again to leave this table. You can come back to it from the home screen.'); break; }
        S.confirm = '';
        if (S.mode === 'player') leavePlayer();
        if (S.mode === 'table' || (S.mode === 'chips' && S.G)) leaveHost();
        S.chipsFor = null; S.mode = 'home'; S.sheet = null; render(); break;
      }
      case 'host': S.setup = { local: false, stack: 1000, sb: 5, bb: 10, lvl: 0, max: 9, rebuy: true, names: [] }; S.mode = 'setup'; render(); break;
      case 'local': S.setup = { local: true, stack: 1000, sb: 5, bb: 10, lvl: 0, max: 10, rebuy: true, names: ['', '', '', ''] }; S.mode = 'setup'; render(); break;
      case 'join': leavePlayer(); S.mode = 'join'; render(); break;
      case 'chips': S.chipsFor = null; S.mode = 'chips'; S.sheet = null; render(); window.scrollTo(0, 0); break;
      case 'countFor': { const s = S.G && S.G.seats[i]; if (!s) break; S.chipsFor = s.id; S.sheet = null; S.mode = 'chips'; render(); window.scrollTo(0, 0); break; }
      case 'preset': { readSetup(); const [a, b, c] = el.dataset.p.split(',').map(Number); Object.assign(S.setup, { stack: a, sb: b, bb: c }); ['fStack', 'fSb', 'fBb'].forEach((id, k) => { const x = $('#' + id); if (x) x.value = [a, b, c][k]; }); render(); break; }
      case 'moreNames': readSetup(); S.setup.names.push(''); render(); $('#nm' + (S.setup.names.length - 1))?.focus(); break;
      case 'resumeHost': resumeHost(store.get('dk.host')); break;
      case 'rejoin': { const pl = store.get('dk.player'); if (pl) joinTable(cleanCode(pl.code), cleanName(pl.name), typeof pl.token === 'string' ? pl.token : ''); break; }
      case 'deal': if (cmd({ c: 'deal' })) S.ui = freshUi(); break;
      case 'menu': S.sheet = 'menu'; render(); break;
      case 'closeSheet': S.sheet = null; render(); break;
      case 'addLocalOpen': S.sheet = 'menu'; render(); setTimeout(() => $('#addName')?.focus(), 30); break;
      case 'openSeat': S.priv = { i, stage: 'cover', actFor: false }; S.ui = freshUi(); S.sheet = 'priv'; render(); break;
      case 'actFor': S.priv = { i, stage: 'hand', actFor: true }; S.ui = freshUi(); S.sheet = 'priv'; render(); break;
      case 'privShow': S.priv.stage = 'hand'; render(); break;
      case 'privClose': S.priv = null; S.sheet = null; S.ui.peek = false; render(); break;
      case 'rebuy': seatCmd('rebuy', i); break;
      case 'away': seatCmd('away', i); break;
      case 'remove': {
        const s = S.G.seats[i];
        if (!s) break;
        if (S.confirm !== 'rm' + s.id) { S.confirm = 'rm' + s.id; render(); break; }
        S.confirm = '';
        seatCmd('remove', i);
        break;
      }
      case 'showSeat': seatCmd('show', i); break;
      case 'lvlUp': cmd({ c: 'lvlUp' }); break;
      case 'lvlDown': cmd({ c: 'lvlDown' }); break;
      case 'pause': cmd({ c: 'pause' }); break;
      case 'endTable': if (S.confirm !== 'end') { S.confirm = 'end'; render(); } else endTable(); break;
      case 'optFourBtn': S.four = !S.four; store.set('dk.four', S.four); render(); break;
      case 'fold': {
        const v = currentView();
        if (v && v.lg && v.lg[0] === 0 && !S.ui.foldArm) { S.ui.foldArm = true; render(); break; }
        doAction('fold'); break;
      }
      case 'check': doAction('check'); break;
      case 'call': doAction('call'); break;
      case 'raiseOpen': S.ui.open = true; render(); break;
      case 'raiseClose': S.ui.open = false; render(); break;
      case 'quick': S.ui.amt = int(el.dataset.x); render(); break;
      case 'raiseGo': { const v = currentView(); if (v && v.lg) doAction(S.ui.amt >= v.lg[4] ? 'allin' : 'raise', S.ui.amt); break; }
      case 'showMine': { const P = S.pl; P.showReq = P.view.h; Net.send({ t: 'cmd', c: 'show' }); render(); break; }
      case 'rebuyMe': { const P = S.pl; P.rbReq = P.view.h; Net.send({ t: 'cmd', c: 'rebuy' }); render(); break; }
      case 'leave': leavePlayer(); store.del('dk.player'); S.mode = 'home'; render(); break;
    }
  });
  document.addEventListener('change', ev => {
    const el = ev.target;
    const d = el.dataset && el.dataset.do;
    if (!d || !S.G) {
      if (el.id === 'amtN') syncAmt(el.value, true);
      return;
    }
    if (d === 'optRebuy') cmd({ c: 'optRebuy', on: el.checked });
    if (d === 'optLock') cmd({ c: 'optLock', on: el.checked });
    if (d === 'optFour') { S.four = el.checked; store.set('dk.four', S.four); render(); }
  });
  function syncAmt(val, fromNumber) {
    const v = currentView();
    if (!v || !v.lg) return;
    const [, , , minTo, maxTo, , , , isBet] = v.lg;
    const x = Math.max(minTo, Math.min(maxTo, int(val, minTo)));
    S.ui.amt = x;
    const r = $('#amtR'), n = $('#amtN'), go = $('#raiseGo');
    if (r && fromNumber) r.value = x;
    if (n && (!fromNumber || document.activeElement !== n)) n.value = x;
    if (n && fromNumber) n.value = x;
    if (go) go.textContent = raiseLabel(x, maxTo, isBet);
    document.querySelectorAll('.quick button').forEach(b => b.classList.toggle('on', int(b.dataset.x) === x));
  }
  document.addEventListener('input', ev => {
    const el = ev.target;
    if (el.id === 'amtR') syncAmt(el.value, false);
    if (el.id === 'amtN') { const v = currentView(); if (v && v.lg) { const x = int(el.value, 0); if (x >= v.lg[3] && x <= v.lg[4]) { S.ui.amt = x; const r = $('#amtR'); if (r) r.value = x; const go = $('#raiseGo'); if (go) go.textContent = raiseLabel(x, v.lg[4], v.lg[8]); } } }
    if (el.id === 'jCode') { const c = cleanCode(el.value); if (c !== el.value) el.value = c; }
  });
  document.addEventListener('submit', ev => {
    const f = ev.target.dataset.form;
    if (!f) return;
    ev.preventDefault();
    const errEl = $('#formErr');
    if (f === 'open') {
      readSetup();
      const st = S.setup;
      const names = st.local ? st.names.map(cleanName).filter(Boolean) : [];
      const dup = names.find((n, k) => names.findIndex(m => m.toLowerCase() === n.toLowerCase()) !== k);
      const cfg = { stack: st.stack, sb: st.sb, bb: st.bb, levelMin: st.lvl, maxSeats: st.local ? 10 : st.max, rebuy: st.rebuy };
      let err = Table.cleanConfig(cfg).error || '';
      if (!err && st.local && names.length < 2) err = 'Add at least two players.';
      else if (!err && dup) err = `Two players are called ${dup}.`;
      if (err) { if (errEl) errEl.textContent = err; return; }
      startHost(cfg, names, st.local);
    } else if (f === 'join') {
      const code = cleanCode($('#jCode').value), name = cleanName($('#jName').value);
      if (code.length !== 4) { errEl.textContent = 'The table code is four letters.'; return; }
      if (!name) { errEl.textContent = 'Pick a name for the table.'; return; }
      const prev = store.get('dk.player');
      const token = prev && prev.code === code && cleanName(prev.name).toLowerCase() === name.toLowerCase() && typeof prev.token === 'string' ? prev.token : '';
      joinTable(code, name, token);
    } else if (f === 'addSeat') {
      const inp = $('#addName');
      const name = cleanName(inp.value);
      if (!name) return;
      if (S.G.seats.some(s => s.name.toLowerCase() === name.toLowerCase())) { toast(`${name} is already seated.`); return; }
      if (cmd({ c: 'addSeat', name })) inp.value = '';
    }
  });
  /* hold to peek, tap for a short peek */
  let peekT0 = 0, peekTimer = 0;
  function setPeek(on) {
    S.ui.peek = on;
    const h = $('#hand');
    if (h) h.classList.toggle('peek', on);
    const st = $('#strength');
    if (st) {
      const cards = S.mode === 'player' ? S.pl && S.pl.cards : S.priv && S.G.seats[S.priv.i] && S.G.seats[S.priv.i].cards;
      const board = S.mode === 'player' ? (S.pl && S.pl.view ? S.pl.view.b : []) : S.G ? S.G.board : [];
      st.innerHTML = on ? esc(strength(cards, board)) : '<span class="note">Hold to look, or tap for a quick peek</span>';
    }
  }
  document.addEventListener('pointerdown', ev => { if (ev.target.closest('#hand')) { clearTimeout(peekTimer); peekT0 = Date.now(); setPeek(true); } });
  const endPeek = ev => {
    if (!S.ui.peek || !peekT0) return;
    const quick = Date.now() - peekT0 < 260 && ev.type === 'pointerup';
    peekT0 = 0;
    clearTimeout(peekTimer);
    if (quick) peekTimer = setTimeout(() => setPeek(false), 2500);
    else setPeek(false);
  };
  document.addEventListener('pointerup', endPeek);
  document.addEventListener('pointercancel', endPeek);
  document.addEventListener('contextmenu', ev => { if (ev.target.closest('#hand')) ev.preventDefault(); });
  document.addEventListener('keydown', ev => { if (ev.target.id === 'hand' && (ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) { ev.preventDefault(); setPeek(true); } });
  document.addEventListener('keyup', ev => { if (ev.target.id === 'hand' && (ev.key === ' ' || ev.key === 'Enter')) setPeek(false); });

  const ro = new ResizeObserver(() => {
    const nw = view.clientWidth < 640;
    if (nw !== S.narrow) { S.narrow = nw; if (S.mode === 'table') render(); }
    else layoutRing();
  });
  ro.observe(view);
  S.narrow = view.clientWidth < 640;

  /* ---------- boot: #ABCD opens the join form with that code ---------- */
  Chips.boot(null, apiBackend);
  const hashCode = cleanCode(location.hash.slice(1));
  if (hashCode.length === 4 && /^#[A-Za-z]{4}$/.test(location.hash)) { S.joinCode = hashCode; S.mode = 'join'; }
  render();
}
