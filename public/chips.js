/* Rack Up chip counter as a Deckless screen. Counting goes through a backend: { ready() -> 'on'|'off', count(blob, chips) -> mapCounts result }. */
const Chips = (() => {
  'use strict';
  const L = ChipLogic;
  const KEY = 'rackup.v1';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const okHex = h => (/^#[0-9a-f]{6}$/i.test(h) ? String(h).toLowerCase() : '#888888');
  const r2 = x => Math.round(x * 100) / 100;
  let state = null, root = null, opts = {}, backend = null, ai = 'wait', aiAsked = false;
  let coolUntil = 0, busy = false, seq = 0, undoSnap = null, tT = 0, roSvg = null, ioTotal = null;
  const media = new Map(), queue = [];
  const $ = s => (root ? root.querySelector(s) : null);

  /* ---------- state ---------- */
  function defaults() {
    return { chips: L.PRESETS.map(([id, name, hex, value, on]) => ({ id, name, hex, value, on: !!on })), cur: '$', buyIn: 500, adjust: { white: 18, red: 22, blue: 9, green: 6, black: 4 }, photos: [], example: true, forId: null };
  }
  function sanitize(s) {
    const d = defaults();
    const chips = (Array.isArray(s.chips) ? s.chips : []).filter(c => c && c.id && c.name).map(c => ({ id: String(c.id), name: String(c.name).slice(0, 24), hex: okHex(c.hex), value: Math.max(0, +c.value || 0), on: !!c.on }));
    const adjust = {};
    if (s.adjust && typeof s.adjust === 'object') for (const [k, v] of Object.entries(s.adjust)) if (Number.isFinite(+v)) adjust[k] = Math.round(+v);
    const photos = Array.isArray(s.photos) ? s.photos.filter(p => p && p.id && p.status === 'done' && p.counts && typeof p.counts === 'object')
      .map(p => ({ id: String(p.id), label: String(p.label || 'Photo'), status: 'done', counts: p.counts, conf: p.conf || {}, unknown: +p.unknown || 0, notes: String(p.notes || '') })) : [];
    return { chips: chips.length ? chips : d.chips, cur: ['$', '€', '£', ''].includes(s.cur) ? s.cur : '$', buyIn: +s.buyIn > 0 ? +s.buyIn : '', adjust, photos, example: !!s.example, forId: s.forId ?? null };
  }
  function persist() {
    if (!state) return null;
    return { ...state, photos: state.photos.filter(p => p.status === 'done').map(p => ({ id: p.id, label: p.label, status: 'done', counts: p.counts, conf: p.conf, unknown: p.unknown, notes: p.notes })) };
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(persist())); } catch (e) { /* storage unavailable */ } }
  function load() { try { const r = localStorage.getItem(KEY); if (r) { const s = JSON.parse(r); if (s && Array.isArray(s.chips)) return sanitize(s); } } catch (e) { /* ignore */ } return null; }
  const active = () => state.chips.filter(c => c.on);
  const photoSum = id => state.photos.reduce((a, p) => a + (p.status === 'done' ? (+p.counts[id] || 0) : 0), 0);
  const count = id => Math.max(0, photoSum(id) + (+state.adjust[id] || 0));
  function setCount(id, v) { v = Math.max(0, Math.min(9999, Math.round(+v) || 0)); state.adjust[id] = v - photoSum(id); state.example = false; }
  function totals() { let t = 0, n = 0; for (const c of active()) { const k = count(c.id); n += k; t += k * c.value; } return { t: r2(t), n }; }
  function lowConf(id) { let m = null; for (const p of state.photos) if (p.status === 'done' && (+p.counts[id] || 0) > 0 && p.conf && p.conf[id] != null) m = m == null ? p.conf[id] : Math.min(m, p.conf[id]); return m != null && m < 0.6; }
  function money(n) { const a = Math.abs(n); return (n < 0 ? '−' : '') + state.cur + a.toLocaleString('en-US', { minimumFractionDigits: Math.round(a * 100) % 100 ? 2 : 0, maximumFractionDigits: 2 }); }
  function short(v) { return state.cur + (v >= 1e6 ? r2(v / 1e6) + 'M' : v >= 1000 ? r2(v / 1000) + 'K' : r2(v)); }
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const lum = h => { const [r, g, b] = rgb(h); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
  const shade = (h, a) => '#' + rgb(h).map(v => Math.round(a < 0 ? v * (1 + a) : v + (255 - v) * a).toString(16).padStart(2, '0')).join('');

  /* ---------- the picture: one side-view stack per colour ---------- */
  function draw() {
    const svg = $('#rkSvg');
    if (!state || !svg) return;
    const W = svg.clientWidth, H = svg.clientHeight;
    if (!W || !H) return;
    const act = active();
    if (!act.length) { svg.innerHTML = ''; return; }
    const n = act.length, colW = W / n, cw = Math.max(18, Math.min(78, colW * 0.7)), ry = cw * 0.19, base = H - 30 - ry, avail = base - 34 - ry;
    const cs = act.map(c => count(c.id)), maxC = Math.max(1, ...cs), t = Math.max(2, Math.min(Math.max(8, cw * 0.22), avail / maxC)), cap = Math.floor(avail / t);
    let defs = '', body = '';
    if (!cs.some(Boolean)) body += `<text class="rk-em" x="${W / 2}" y="${Math.max(40, base * 0.45)}">${ai === 'on' ? 'Take a photo or tap + below' : 'Tap + below to add your chips'}</text>`;
    act.forEach((c, i) => {
      const k = Math.min(cs[i], cap), cx = colW * (i + 0.5), x0 = cx - cw / 2, hx = c.hex, dk = shade(hx, -0.4), sp = lum(hx) > 0.6 ? '#7a1328' : '#fbf6ea', top = base - k * t;
      defs += `<pattern id="rkp${i}" width="${cw}" height="${t}" patternUnits="userSpaceOnUse" patternTransform="translate(${x0} ${base})"><rect width="${cw}" height="${t}" fill="${hx}"/>${[0.08, 0.45, 0.82].map(f => `<rect x="${cw * f}" width="${cw * 0.1}" height="${t}" fill="${sp}"/>`).join('')}<rect y="${t - 0.7}" width="${cw}" height=".7" fill="rgba(0,0,0,.4)"/></pattern>`;
      body += `<ellipse cx="${cx}" cy="${base + ry * 0.7}" rx="${cw * 0.64}" ry="${ry * 0.9}" fill="rgba(0,0,0,.3)"/>`;
      if (!k) body += `<ellipse cx="${cx}" cy="${base}" rx="${cw / 2}" ry="${ry}" fill="none" stroke="rgba(251,246,234,.4)" stroke-dasharray="4 4"/>`;
      else body += `<ellipse cx="${cx}" cy="${base}" rx="${cw / 2}" ry="${ry}" fill="${dk}"/><rect x="${x0}" y="${top}" width="${cw}" height="${k * t}" fill="url(#rkp${i})"/><rect x="${x0}" y="${top}" width="${cw}" height="${k * t}" fill="url(#rkcyl)"/><ellipse cx="${cx}" cy="${top}" rx="${cw / 2}" ry="${ry}" fill="${hx}" stroke="${dk}" stroke-width=".8"/><ellipse cx="${cx}" cy="${top}" rx="${cw * 0.43}" ry="${ry * 0.8}" fill="none" stroke="${sp}" stroke-width="${Math.max(2, cw * 0.07)}" stroke-dasharray="${cw * 0.1} ${cw * 0.13}"/><ellipse cx="${cx}" cy="${top}" rx="${cw * 0.28}" ry="${ry * 0.52}" fill="${shade(hx, 0.2)}"/>`;
      body += `<text class="rk-cn" x="${cx}" y="${(k ? top : base) - ry - 9}">${cs[i]}</text><text class="rk-dv" x="${cx}" y="${H - 8}">${esc(short(c.value))}</text>`;
    });
    svg.innerHTML = `<defs><linearGradient id="rkcyl" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity=".35"/><stop offset=".32" stop-color="#fff" stop-opacity=".16"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".42"/></linearGradient>${defs}</defs>${body}`;
  }

  /* ---------- rendering ---------- */
  function targetLine() {
    const T = opts.target;
    if (!T) return;
    const { t } = totals();
    const st = L.toStack(t);
    const use = $('#rkUse');
    if (use) {
      use.disabled = st < 1;
      use.textContent = st < 1 ? 'Count some chips first' : T.rebuy ? `Rebuy ${T.name} for ${st.toLocaleString('en-US')}` : `Use ${st.toLocaleString('en-US')} as ${T.name}’s stack`;
    }
    const nowEl = $('#rkNow');
    if (nowEl) nowEl.textContent = `${T.name} has ${Number(T.stack).toLocaleString('en-US')} now${st !== t && st >= 1 ? `. ${money(t)} rounds to ${st.toLocaleString('en-US')} chips.` : '.'}`;
  }
  function update() {
    if (!state) return;
    save();
    if (!root) return;
    const { t, n } = totals(), txt = money(t), tot = $('#rkTotal');
    if (tot.textContent !== txt) { tot.textContent = txt; tot.classList.remove('bump'); void tot.offsetWidth; tot.classList.add('bump'); }
    $('#rkN').textContent = n === 1 ? '1 chip' : n.toLocaleString('en-US') + ' chips';
    const b = +state.buyIn, x = r2(t - b), d = b > 0 ? (x > 0 ? 'Up ' + money(x) : x < 0 ? 'Down ' + money(-x) : 'Even') : '';
    $('#rkDelta').textContent = d; $('#rkBarT').textContent = txt; $('#rkBarD').textContent = opts.target ? '' : d;
    const bi = $('#rkBuy');
    if (bi && document.activeElement !== bi) bi.value = state.buyIn || '';
    $('#rkEx').hidden = !state.example;
    for (const row of root.querySelectorAll('#rkRows .rk-row')) {
      const c = state.chips.find(z => z.id === row.dataset.id);
      if (!c) continue;
      const k = count(c.id), inp = row.querySelector('.rk-cnt');
      if (document.activeElement !== inp) inp.value = k;
      row.querySelector('.rk-each').textContent = money(c.value) + ' each';
      row.querySelector('.rk-amt').textContent = money(r2(k * c.value));
      row.querySelector('.rk-flag').hidden = !lowConf(c.id);
    }
    targetLine();
    draw();
  }
  function renderRows() {
    if (!root) return;
    const a = active();
    $('#rkRows').innerHTML = a.length ? a.map(c => `<div class="rk-row" data-id="${esc(c.id)}"><span class="rk-sw" style="--c:${okHex(c.hex)}"></span><div class="rk-nm"><b>${esc(c.name)}<span class="rk-flag" title="The photo was hard to read for this color. Check the count." hidden>check</span></b><small class="rk-each"></small></div><div class="rk-st"><button type="button" data-d="-1" aria-label="One less ${esc(c.name)}">−</button><input class="rk-cnt" id="rkc-${esc(c.id)}" type="text" inputmode="numeric" autocomplete="off" aria-label="${esc(c.name)} chips"><button type="button" data-d="1" aria-label="One more ${esc(c.name)}">+</button></div><div class="rk-amt"></div></div>`).join('') : '<p class="note">No chip colors are in use. Turn some on under Chip values.</p>';
    update();
  }
  function renderPhotos() {
    if (!root) return;
    const el = $('#rkPhotos');
    $('#rkTips').hidden = ai !== 'on';
    if (!state.photos.length) { el.innerHTML = `<p class="note">${ai === 'on' ? 'No photos yet. Each photo you add is counted and added to your total.' : ai === 'off' ? (opts.offNote || 'Photo counting isn’t available here. Count by hand in the rows.') : 'Getting photo counting ready…'}</p>`; return; }
    el.innerHTML = state.photos.map(p => {
      const m = media.get(p.id);
      let line;
      if (p.status === 'counting') line = '<p><span class="rk-spin"></span>Counting chips…</p>';
      else if (p.status === 'error') line = `<p class="rk-err">${esc(p.err || 'Something went wrong.')}</p>`;
      else {
        let n = 0, v = 0;
        for (const c of active()) { const k = +p.counts[c.id] || 0; n += k; v += k * c.value; }
        line = `<p>${n} chips, ${esc(money(r2(v)))}</p>` + (p.unknown ? `<p class="rk-err">${p.unknown} chip${p.unknown > 1 ? 's' : ''} in a color you haven’t set up. Add it under Chip values, then type its count.</p>` : '') + (p.notes ? `<p>${esc(p.notes)}</p>` : '');
      }
      const retry = p.status === 'error' && m && m.blob && ai === 'on' ? `<button class="btn sm" type="button" data-retry="${esc(p.id)}">Retry</button>` : '';
      return `<div class="rk-ph">${m ? `<img src="${esc(m.url)}" alt="">` : '<span class="rk-noimg"></span>'}<div><b>${esc(p.label)}</b>${line}${retry}</div><button class="rk-x" type="button" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.label)}">×</button></div>`;
    }).join('');
  }
  function renderSetup() {
    if (!root) return;
    $('#rkVh').textContent = 'Value' + (state.cur ? ' (' + state.cur + ')' : '');
    $('#rkCur').value = state.cur;
    $('#rkSetup').innerHTML = state.chips.map(c => `<div class="rk-cr" data-id="${esc(c.id)}"><input type="color" class="rk-hx" value="${okHex(c.hex)}" aria-label="${esc(c.name)} color"><input type="text" class="rk-nmi" value="${esc(c.name)}" maxlength="24" aria-label="Chip name"><input type="number" class="rk-v" value="${c.value}" min="0" step="any" inputmode="decimal" aria-label="${esc(c.name)} value"><label class="rk-tog"><input type="checkbox" class="rk-on"${c.on ? ' checked' : ''} aria-label="Use ${esc(c.name)}"></label><button type="button" class="rk-x" data-del aria-label="Remove ${esc(c.name)}">×</button></div>`).join('');
  }
  function renderAll() { renderSetup(); renderRows(); renderPhotos(); }
  function toast(msg, snapStr) {
    if (!root) return;
    undoSnap = snapStr || null;
    $('#rkTmsg').textContent = msg;
    $('#rkUndo').hidden = !snapStr;
    $('#rkToast').classList.add('on');
    clearTimeout(tT);
    tT = setTimeout(() => { const t = $('#rkToast'); if (t) t.classList.remove('on'); }, 6000);
  }
  const snap = () => JSON.stringify(state);
  function clearCounts(msg) { const s = snap(); state.adjust = {}; state.photos = []; state.example = false; renderAll(); if (msg) toast(msg, s); }
  function setAI(v) {
    ai = v;
    if (!root) return;
    const on = v === 'on';
    for (const id of ['rkTakeL', 'rkPickL']) { $('#' + id).hidden = v === 'off'; $('#' + id).setAttribute('aria-disabled', on ? 'false' : 'true'); }
    $('#rkCam').disabled = $('#rkLib').disabled = !on;
    $('#rkAi').textContent = on ? 'Shoot each color from the side. Every photo adds to your count.' : v === 'off' ? (opts.offNote || 'Photo counting isn’t available here. Count by hand below.') : 'Getting photo counting ready…';
    if (state) { renderPhotos(); draw(); }
  }
  async function initAI() {
    if (aiAsked) return setAI(ai);
    aiAsked = true;
    let v = 'off';
    try { v = backend ? await backend.ready() : 'off'; } catch (e) { v = 'off'; }
    setAI(v === 'on' ? 'on' : 'off');
  }

  /* ---------- photos ---------- */
  async function prep(p, file) {
    const m = media.get(p.id) || {};
    if (m.blob) return m.blob;
    const url = m.url || URL.createObjectURL(file);
    media.set(p.id, { url });
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('decode')); i.src = url; });
    const s = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * s)); cv.height = Math.max(1, Math.round(img.naturalHeight * s));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const blob = await new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.85));
    media.set(p.id, { url, blob });
    return blob;
  }
  async function runCount(p, file) {
    const done = () => { renderPhotos(); update(); };
    if (!state.photos.includes(p)) return;
    let blob;
    try { blob = await prep(p, file); } catch (e) { p.status = 'error'; p.err = 'This photo couldn’t be opened. Try a JPEG or PNG.'; return done(); }
    if (ai !== 'on') { p.status = 'error'; p.err = 'Photo counting isn’t available here. Count by hand.'; return done(); }
    if (Date.now() < coolUntil) { p.status = 'error'; p.err = 'Photo counting is busy. Wait a minute, then tap Retry.'; return done(); }
    const chips = active();
    if (!chips.length) { p.status = 'error'; p.err = 'Turn on at least one chip color first.'; return done(); }
    p.status = 'counting'; renderPhotos();
    try {
      const m = await backend.count(blob, chips.map(c => ({ id: c.id, name: c.name, hex: c.hex })));
      if (!m) throw { code: 'parse' };
      Object.assign(p, { counts: m.counts, conf: m.conf || {}, unknown: m.unknown || 0, notes: m.notes || '', status: 'done', err: '' });
    } catch (e) {
      p.status = 'error';
      if (e && e.code === 'not_granted') { setAI('off'); p.err = 'Photo counting was turned off for this page. Count by hand.'; }
      else if (e && e.code === 'rate_limited') { coolUntil = Date.now() + 60000; p.err = 'Too many photos at once. Wait a minute, then tap Retry.'; }
      else if (e && e.code === 'too_big') p.err = 'That photo is too large. Try a smaller one.';
      else p.err = 'The count didn’t come back readable. Tap Retry or count by hand.';
    }
    done();
  }
  async function pump() { if (busy) return; busy = true; try { while (queue.length) { const j = queue.shift(); await runCount(j.p, j.file); } } finally { busy = false; } }
  function addFiles(files) {
    if (ai !== 'on' || !files || !files.length) return;
    if (state.example) { state.adjust = {}; state.photos = []; state.example = false; }
    for (const f of files) {
      if (f.type && !f.type.startsWith('image/')) continue;
      const p = { id: 'p' + Date.now().toString(36) + (seq++), label: 'Photo ' + (state.photos.length + 1), status: 'counting', counts: {}, conf: {}, unknown: 0, notes: '' };
      media.set(p.id, { url: URL.createObjectURL(f) });
      state.photos.push(p);
      queue.push({ p, file: f });
    }
    renderPhotos(); update(); pump();
  }

  /* ---------- markup ---------- */
  function shellHTML() {
    const T = opts.target;
    return `<div class="rk" id="rk">
<div class="rk-sticky" id="rkSticky" aria-hidden="true"><span>Total</span><b id="rkBarT"></b><span id="rkBarD"></span></div>
<section class="rk-band"><div class="rk-in">
<h1 class="rk-h">${T ? `${esc(T.name)}’s chips` : 'Count chips'}</h1>
<div class="rk-tw" id="rkTw"><div class="rk-total" id="rkTotal" aria-live="polite">0</div>
<div class="rk-sub"><span id="rkN">0 chips</span>${T ? '<span id="rkNow"></span>' : '<label class="rk-bi" for="rkBuy">Buy-in <input id="rkBuy" type="number" inputmode="decimal" min="0" step="any" placeholder="0"></label><span class="rk-delta" id="rkDelta"></span>'}</div>
${T ? '<span id="rkDelta" hidden></span>' : ''}<div class="rk-ex" id="rkEx" hidden><span>These are example counts.</span><button class="rk-link" id="rkExClear" type="button">Clear them and start</button></div></div>
<div class="rk-fig"><svg id="rkSvg" role="img" aria-label="Your chips stacked by color"></svg></div>
<div class="rk-act"><label class="btn pri" id="rkTakeL" for="rkCam" aria-disabled="true">Take a photo</label><label class="btn rk-sec" id="rkPickL" for="rkLib" aria-disabled="true">Choose photos</label>
<span class="rk-ai" id="rkAi">Getting photo counting ready…</span>
<input type="file" id="rkCam" accept="image/*" capture="environment" hidden disabled><input type="file" id="rkLib" accept="image/*" multiple hidden disabled></div>
</div></section>
<div class="rk-main">
<section aria-labelledby="rkHc"><h2 id="rkHc">Count</h2>
<p class="note rk-hint">Photos fill these in and can miss a chip or two. Rows marked <span class="rk-flag" style="margin:0">check</span> came from a hard-to-read photo. Tap − or + or type a number to fix any row.</p>
<div id="rkRows"></div><div class="rk-foot"><button class="btn sm" id="rkCopy" type="button">Copy summary</button><button class="btn sm" id="rkClear" type="button">Clear counts</button></div></section>
<div class="rk-side">
<section class="rk-panel" aria-labelledby="rkHp"><h2 id="rkHp">Photos</h2><ul class="rk-tips" id="rkTips" hidden><li>Shoot stacks from the side at chip height, one color per stack.</li><li>Keep stacks under about 20 chips. Split taller ones.</li><li>Use even light and avoid glare on the chip edges.</li><li>Most accurate: spread chips flat and shoot from straight above.</li></ul><div id="rkPhotos"></div></section>
<section class="rk-panel" aria-labelledby="rkHv"><div class="rk-sh"><h2 id="rkHv">Chip values</h2><label for="rkCur">Currency <select id="rkCur"><option value="$">$</option><option value="€">€</option><option value="£">£</option><option value="">None</option></select></label></div>
${T ? '<p class="note">Set each color to what it is worth in table chips.</p>' : ''}
<div class="rk-cr rk-crh" aria-hidden="true"><span>Color</span><span>Name</span><span id="rkVh">Value</span><span>Use</span><span></span></div>
<div id="rkSetup"></div>
<form class="rk-cr rk-addf" id="rkAddf" novalidate><input type="color" id="rkAc" value="#1aa39a" aria-label="New chip color"><input type="text" id="rkAn" maxlength="24" placeholder="New color, e.g. Teal" aria-label="New chip name"><input type="number" id="rkAv" min="0" step="any" inputmode="decimal" placeholder="Value" aria-label="New chip value"><button class="rk-add" type="submit">Add</button></form>
<p class="rk-aerr" id="rkAerr" role="alert"></p><button class="btn sm" id="rkRestore" type="button">Restore default colors</button></section>
</div></div>
${T ? '<div class="dock rk-dock"><button class="btn" type="button" data-rk="back">Back to table</button><button class="btn pri big" type="button" id="rkUse" data-rk="use">Use as stack</button></div>' : ''}
<div class="rk-toast" id="rkToast" role="status"><span id="rkTmsg"></span><button id="rkUndo" type="button">Undo</button></div>
</div>`;
  }

  /* ---------- events, bound to the screen's own root ---------- */
  function bind(el) {
    const chipOf = e => { const r = e.target.closest('.rk-cr[data-id]'); return r ? state.chips.find(c => c.id === r.dataset.id) : null; };
    el.addEventListener('change', e => {
      const t = e.target;
      if (t.id === 'rkCam' || t.id === 'rkLib') { addFiles([...t.files]); t.value = ''; return; }
      if (t.id === 'rkCur') { state.cur = t.value; renderAll(); return; }
      const c = chipOf(e);
      if (!c) return;
      if (t.classList.contains('rk-nmi')) {
        const v = t.value.trim();
        if (!v || state.chips.some(z => z !== c && z.name.toLowerCase() === v.toLowerCase())) { t.value = c.name; toast(v ? 'Another chip already uses that name.' : 'A chip needs a name.'); return; }
        c.name = v.slice(0, 24); renderRows();
      }
      if (t.classList.contains('rk-on')) { c.on = t.checked; renderRows(); renderPhotos(); }
    });
    el.addEventListener('input', e => {
      const t = e.target;
      if (t.classList.contains('rk-cnt')) {
        const v = t.value.replace(/\D/g, '');
        if (v !== t.value) t.value = v;
        if (v === '') return;
        setCount(t.closest('.rk-row').dataset.id, +v); update(); return;
      }
      if (t.id === 'rkBuy') { const v = parseFloat(t.value); state.buyIn = v > 0 ? v : ''; update(); return; }
      const c = chipOf(e);
      if (!c) return;
      if (t.classList.contains('rk-v')) { const v = parseFloat(t.value); c.value = v >= 0 ? v : 0; update(); renderPhotos(); }
      if (t.classList.contains('rk-hx')) { c.hex = okHex(t.value); const sw = root.querySelector(`#rkRows .rk-row[data-id="${CSS.escape(c.id)}"] .rk-sw`); if (sw) sw.style.setProperty('--c', c.hex); update(); }
    });
    el.addEventListener('focusout', e => { if (e.target.classList.contains('rk-cnt')) setTimeout(update, 0); });
    el.addEventListener('focusin', e => { if (e.target.classList.contains('rk-cnt')) e.target.select(); });
    el.addEventListener('submit', e => {
      if (e.target.id !== 'rkAddf') return;
      e.preventDefault();
      const name = $('#rkAn').value.trim(), v = parseFloat($('#rkAv').value), err = $('#rkAerr');
      if (!name) { err.textContent = 'Give the new color a name, like Teal.'; return; }
      if (state.chips.some(c => c.name.toLowerCase() === name.toLowerCase())) { err.textContent = 'You already have a chip called ' + name + '.'; return; }
      if (!(v >= 0)) { err.textContent = 'Enter what one ' + name + ' chip is worth.'; return; }
      err.textContent = '';
      state.chips.push({ id: 'c' + Date.now().toString(36) + (seq++), name: name.slice(0, 24), hex: okHex($('#rkAc').value), value: v, on: true });
      e.target.reset(); renderSetup(); renderRows();
    });
    el.addEventListener('click', e => {
      const t = e.target;
      const step = t.closest('.rk-st button[data-d]');
      if (step) { const id = step.closest('.rk-row').dataset.id; setCount(id, count(id) + (+step.dataset.d)); update(); return; }
      const retry = t.closest('[data-retry]');
      if (retry) {
        const p = state.photos.find(z => z.id === retry.dataset.retry);
        if (!p) return;
        if (Date.now() < coolUntil) { p.err = 'Still busy. Try again in a moment.'; renderPhotos(); return; }
        p.status = 'counting'; renderPhotos(); queue.push({ p, file: null }); pump(); return;
      }
      const rm = t.closest('[data-rm]');
      if (rm) { const s = snap(), p = state.photos.find(z => z.id === rm.dataset.rm); state.photos = state.photos.filter(z => z !== p); renderPhotos(); update(); toast((p ? p.label : 'Photo') + ' removed', s); return; }
      if (t.closest('.rk-cr [data-del]')) { const c = chipOf(e); if (!c) return; const s = snap(); state.chips = state.chips.filter(z => z !== c); renderAll(); toast(c.name + ' removed', s); return; }
      const id = (t.closest('button') || {}).id;
      if (id === 'rkRestore') { const s = snap(); state.chips = defaults().chips; renderAll(); toast('Default colors restored', s); }
      else if (id === 'rkClear') clearCounts('Counts cleared');
      else if (id === 'rkExClear') clearCounts('');
      else if (id === 'rkUndo') {
        if (!undoSnap) return;
        state = sanitize(JSON.parse(undoSnap)); undoSnap = null;
        $('#rkToast').classList.remove('on'); renderAll();
      } else if (id === 'rkCopy') {
        const b = t.closest('button'), { t: tot, n } = totals();
        const lines = active().filter(c => count(c.id) > 0).map(c => `${c.name}: ${count(c.id)} × ${money(c.value)} = ${money(r2(count(c.id) * c.value))}`);
        lines.push(`Total: ${money(tot)} (${n} chips)`);
        if (+state.buyIn > 0 && !opts.target) lines.push(`Buy-in ${money(+state.buyIn)}: ${$('#rkDelta').textContent}`);
        const done = m => { b.textContent = m; setTimeout(() => { b.textContent = 'Copy summary'; }, 1800); };
        try { navigator.clipboard.writeText(lines.join('\n')).then(() => done('Copied'), () => done('Copy blocked here')); } catch (err) { done('Copy blocked here'); }
      }
      const act = t.closest('[data-rk]');
      if (act && act.dataset.rk === 'back' && opts.onBack) opts.onBack();
      if (act && act.dataset.rk === 'use' && opts.onUse && !act.disabled) {
        if (opts.onUse(L.toStack(totals().t)) !== false) { state.forId = null; save(); }
      }
    });
  }

  /* ---------- lifecycle ---------- */
  function boot(data, be) {
    backend = be || backend;
    state = (data && Array.isArray(data.chips) ? sanitize(data) : null) || load() || defaults();
  }
  function mounted(el) { return !!(root && el && el.contains(root)); }
  function mount(el, o) {
    if (!state) boot(null);
    o = o || {};
    const tid = x => (x && x.target ? x.target.id : null);
    const sameTarget = mounted(el) && tid(o) === tid(opts);
    opts = o;
    if (sameTarget) { update(); return; }
    unmount();
    /* counting for a seat starts from zero, once per seat */
    if (o.target && state.forId !== o.target.id) { state.adjust = {}; state.photos = []; state.example = false; state.forId = o.target.id; }
    if (!o.target && state.forId != null) { state.forId = null; }
    el.innerHTML = shellHTML();
    root = el.querySelector('#rk');
    bind(root);
    roSvg = new ResizeObserver(() => draw());
    roSvg.observe($('#rkSvg'));
    ioTotal = new IntersectionObserver(([en]) => { const b = $('#rkSticky'); if (b) b.classList.toggle('on', !en.isIntersecting && en.boundingClientRect.top < 0); });
    ioTotal.observe($('#rkTw'));
    setAI(ai);
    renderAll();
    initAI();
  }
  function unmount() {
    if (roSvg) roSvg.disconnect();
    if (ioTotal) ioTotal.disconnect();
    roSvg = ioTotal = null;
    root = null;
  }
  return { boot, mount, unmount, mounted, persist, totals: () => (state ? totals() : { t: 0, n: 0 }), setAI };
})();
if (typeof module !== 'undefined') module.exports = Chips;
