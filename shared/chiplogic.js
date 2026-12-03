/* Rack Up logic: the chip-count prompt and a forgiving parser for the answer. No DOM. */
const ChipLogic = (() => {
  'use strict';
  const SYN = { grey: 'gray', violet: 'purple', lavender: 'purple', lilac: 'purple', gold: 'yellow', golden: 'yellow', navy: 'blue', 'dark blue': 'blue', 'light blue': 'blue', ivory: 'white', cream: 'white', magenta: 'pink', fuchsia: 'pink', silver: 'gray', charcoal: 'black', crimson: 'red', maroon: 'red', lime: 'green', 'dark green': 'green' };
  /* id, name, colour, value, in use */
  const PRESETS = [['white', 'White', '#f2f1ec', 1, 1], ['red', 'Red', '#d3263a', 5, 1], ['blue', 'Blue', '#2457c5', 10, 1], ['green', 'Green', '#1f9a4d', 25, 1], ['black', 'Black', '#1d1d20', 100, 1], ['purple', 'Purple', '#7b3fb8', 500, 0], ['yellow', 'Yellow', '#f2c230', 1000, 0], ['pink', 'Pink', '#f07bb0', 2.5, 0], ['orange', 'Orange', '#f0782a', 5000, 0], ['gray', 'Gray', '#8d9499', 20, 0]];

  function tryParse(s) { try { return JSON.parse(s); } catch (e) { return undefined; } }
  /* Pull the first JSON object or array out of a reply that may carry fences or chatter. */
  function extractJSON(t) {
    if (t == null) return null;
    if (typeof t === 'object') return t;
    const s = String(t).replace(/```(?:json)?/gi, '').trim();
    let v = tryParse(s);
    if (v !== undefined && v !== null && typeof v === 'object') return v;
    const cands = [];
    const a = s.indexOf('{'), b = s.lastIndexOf('}'), c = s.indexOf('['), d = s.lastIndexOf(']');
    if (a >= 0 && b > a) cands.push([a, s.slice(a, b + 1)]);
    if (c >= 0 && d > c) cands.push([c, s.slice(c, d + 1)]);
    cands.sort((x, y) => x[0] - y[0]);
    for (const [, x] of cands) {
      const noTrail = x.replace(/,\s*([}\]])/g, '$1');
      for (const y of [x, noTrail, noTrail.replace(/'/g, '"')]) {
        v = tryParse(y);
        if (v !== undefined && v !== null && typeof v === 'object') return v;
      }
    }
    return null;
  }
  function toNum(x) {
    if (typeof x === 'number') return x;
    const n = parseFloat(String(x == null ? '' : x).replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(n) ? n : NaN;
  }
  function toConf(x) {
    let v = toNum(x);
    if (!Number.isFinite(v)) return null;
    if (v > 1) v = v / 100;
    return Math.max(0, Math.min(1, v));
  }
  function normName(s) { return String(s == null ? '' : s).toLowerCase().trim().replace(/\s+chips?$/, '').replace(/\s+/g, ' '); }

  /* Map a reply onto the player's chips: {counts:{id:n}, conf:{id:0..1}, unknown, notes} or null if unreadable. */
  function mapCounts(raw, chips) {
    const obj = extractJSON(raw);
    if (!obj) return null;
    const src = Array.isArray(obj) ? obj : (obj.counts || obj.chips || obj.results || obj);
    let notes = Array.isArray(obj) ? '' : (obj.notes || obj.note || '');
    if (Array.isArray(notes)) notes = notes.join(' ');
    let list = [];
    if (Array.isArray(src)) {
      list = src.filter(r => r && typeof r === 'object').map(r => ({
        color: r.color != null ? r.color : (r.name != null ? r.name : r.colour),
        count: r.count != null ? r.count : (r.n != null ? r.n : r.qty),
        confidence: r.confidence != null ? r.confidence : r.conf
      }));
    } else if (src && typeof src === 'object') {
      list = Object.entries(src).filter(([k]) => !/^notes?$/i.test(k))
        .map(([k, v]) => (v && typeof v === 'object' ? { color: k, count: v.count, confidence: v.confidence } : { color: k, count: v }));
    }
    if (!list.length) return null;
    const idx = new Map(chips.map(c => [normName(c.name), c.id]));
    const out = { counts: {}, conf: {}, unknown: 0, notes: typeof notes === 'string' ? notes.slice(0, 400) : '' };
    let seen = 0;
    for (const r of list) {
      const k = normName(r.color);
      let n = Math.round(toNum(r.count));
      if (!Number.isFinite(n)) continue;
      n = Math.max(0, Math.min(5000, n));
      seen++;
      const id = idx.get(k) || idx.get(SYN[k]) || idx.get(k.replace(/s$/, ''));
      if (!id) { out.unknown += n; continue; }
      out.counts[id] = (out.counts[id] || 0) + n;
      const cf = toConf(r.confidence);
      if (cf != null) out.conf[id] = out.conf[id] == null ? cf : Math.min(out.conf[id], cf);
    }
    return seen ? out : null;
  }

  function buildPrompt(chips) {
    return 'Count the poker chips in this photo.\n\nThe player\'s chip colors (use these exact names): ' +
      chips.map(c => JSON.stringify(c.name) + ' (about ' + c.hex + ')').join(', ') + '.\n\nHow to count:\n' +
      '- Side-view stacks: count every chip in each stack one by one, using the edge stripes and the seams between chips. Work stack by stack, bottom to top.\n' +
      '- Chips lying flat or spread out (top-down view): count each visible chip once.\n' +
      '- Never count a chip twice. Ignore cards, cash, cups and other objects.\n' +
      '- A chip whose color matches none of the listed names goes under "unknown".\n' +
      '- If two listed colors look alike (for example red and pink, or black and dark blue), pick the closest and lower the confidence.\n' +
      '- If a stack is partly hidden, blurry or cut off, give your best estimate, lower the confidence, and say so in notes.\n\n' +
      'Reply with JSON only, no other text:\n{"counts":[{"color":"<listed name or unknown>","count":<integer>,"confidence":<number from 0 to 1>}],"notes":"<one or two short sentences, or empty>"}\n' +
      'Include every listed color, with count 0 when none are visible.';
  }

  /* Chip list a client may send: trimmed names, #rrggbb colours, at most 24. */
  function cleanChips(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const c of list.slice(0, 24)) {
      if (!c || typeof c !== 'object') continue;
      const id = String(c.id ?? '').slice(0, 40);
      const name = String(c.name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name, hex: /^#[0-9a-f]{6}$/i.test(c.hex) ? String(c.hex).toLowerCase() : '#888888' });
    }
    return out;
  }

  /* A counted total as a whole-chip table stack. */
  const toStack = total => Math.max(0, Math.round(Number(total) || 0));

  return { SYN, PRESETS, extractJSON, toNum, toConf, normName, mapCounts, buildPrompt, cleanChips, toStack };
})();
if (typeof module !== 'undefined') module.exports = ChipLogic;
