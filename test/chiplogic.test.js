const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/chiplogic.js');

const chips = [{ id: 'white', name: 'White', hex: '#f2f1ec' }, { id: 'red', name: 'Red', hex: '#d3263a' }, { id: 'blue', name: 'Blue', hex: '#2457c5' }, { id: 'c1', name: 'Teal', hex: '#1aa39a' }];

test('clean JSON maps onto chip ids with confidence', () => {
  const m = C.mapCounts('{"counts":[{"color":"White","count":12,"confidence":0.9},{"color":"red","count":"7","confidence":45},{"color":"unknown","count":3}],"notes":"One stack is cut off."}', chips);
  assert.deepEqual(m.counts, { white: 12, red: 7 });
  assert.deepEqual(m.conf, { white: 0.9, red: 0.45 });
  assert.equal(m.unknown, 3);
  assert.equal(m.notes, 'One stack is cut off.');
});

test('fences, chatter, trailing commas, single quotes and synonyms', () => {
  const raw = "Here you go:\n```json\n{'counts':[{'color':'navy chips','count':4,},{'color':'ivory','count':2.6}],}\n```\nHope that helps";
  const m = C.mapCounts(raw, chips);
  assert.deepEqual(m.counts, { blue: 4, white: 3 });
});

test('object form, plural names, and duplicates add up', () => {
  const m = C.mapCounts({ counts: { reds: 5, Red: { count: 2, confidence: 0.3 }, teal: 1, notes: 'x' } }, chips);
  assert.deepEqual(m.counts, { red: 7, c1: 1 });
  assert.equal(m.conf.red, 0.3);
});

test('bare array, clamps, and unreadable replies', () => {
  assert.deepEqual(C.mapCounts('[{"name":"Blue","n":-4},{"colour":"White","qty":99999}]', chips).counts, { blue: 0, white: 5000 });
  assert.equal(C.mapCounts('I could not see any chips.', chips), null);
  assert.equal(C.mapCounts('{"counts":[]}', chips), null);
  assert.equal(C.mapCounts('{"counts":[{"color":"Red","count":"lots"}]}', chips), null);
  assert.equal(C.mapCounts(null, chips), null);
});

test('prompt lists every chip by its exact name and asks for JSON', () => {
  const p = C.buildPrompt(chips);
  for (const c of chips) assert.ok(p.includes(JSON.stringify(c.name)));
  assert.match(p, /Reply with JSON only/);
});

test('client chip lists are cleaned', () => {
  const out = C.cleanChips([{ id: 'a', name: '  Red  ', hex: '#ABCDEF' }, { id: 'a', name: 'dup' }, { id: 'b', name: '', hex: '#fff' }, null, { id: 'c', name: 'Blue', hex: 'javascript:' }]);
  assert.deepEqual(out, [{ id: 'a', name: 'Red', hex: '#abcdef' }, { id: 'c', name: 'Blue', hex: '#888888' }]);
  assert.deepEqual(C.cleanChips('nope'), []);
  assert.equal(C.toStack(1250.5), 1251);
  assert.equal(C.toStack(-3), 0);
});
