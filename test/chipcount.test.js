const test = require('node:test');
const assert = require('node:assert/strict');
const CC = require('../server/chipcount.js');

const chips = [{ id: 'white', name: 'White', hex: '#f2f1ec' }, { id: 'red', name: 'Red', hex: '#d3263a' }];
const b64 = Buffer.from('fake image bytes').toString('base64');
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const reply = text => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] });

test('photos: data URLs and raw base64 are accepted; other input is refused', () => {
  assert.deepEqual(CC.parseImage('data:image/png;base64,' + b64), { data: b64, type: 'image/png' });
  assert.deepEqual(CC.parseImage(b64), { data: b64, type: 'image/jpeg' });
  assert.deepEqual(CC.parseImage(b64.slice(0, 8) + '\n' + b64.slice(8), 'IMAGE/WEBP'), { data: b64, type: 'image/webp' });
  assert.equal(CC.parseImage('data:image/svg+xml;base64,' + b64).status, 415);
  assert.equal(CC.parseImage('').status, 400);
  assert.equal(CC.parseImage('not base64!').status, 400);
  assert.equal(CC.parseImage('A'.repeat(CC.MAX_BASE64 + 4)).status, 413);
  assert.equal(CC.parseImage(42).status, 400);
});

test('request: one image before the prompt, chosen model, no sampling parameters', () => {
  const r = CC.buildRequest('claude-sonnet-5-5', { data: b64, type: 'image/jpeg' }, chips);
  assert.equal(r.model, 'claude-sonnet-5-5');
  assert.ok(r.max_tokens >= 1024);
  const [img, txt] = r.messages[0].content;
  assert.deepEqual(img, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } });
  assert.equal(txt.type, 'text');
  assert.match(txt.text, /"White".*"Red"/s);
  for (const k of ['temperature', 'top_p', 'top_k']) assert.ok(!(k in r), `${k} is not sent`);
});

test('reply parsing: text blocks only, thinking skipped, refusals and junk are unreadable', () => {
  const withThinking = { content: [{ type: 'thinking', thinking: '{"counts":[{"color":"Red","count":99}]}' }, { type: 'text', text: 'Here: {"counts":[{"color":"Red","count":3,"confidence":0.5}],"notes":"Blurry."}' }] };
  assert.equal(CC.replyText(withThinking), 'Here: {"counts":[{"color":"Red","count":3,"confidence":0.5}],"notes":"Blurry."}');
  assert.deepEqual(CC.parseReply(withThinking, chips), { counts: { red: 3 }, conf: { red: 0.5 }, unknown: 0, notes: 'Blurry.' });
  const split = { content: [{ type: 'text', text: '```json\n{"counts":[{"color":"white",' }, { type: 'text', text: '"count":12}]}\n```' }] };
  assert.deepEqual(CC.parseReply(split, chips).counts, { white: 12 });
  assert.equal(CC.parseReply({ stop_reason: 'refusal', content: [{ type: 'text', text: '{"counts":[{"color":"Red","count":1}]}' }] }, chips), null);
  assert.equal(CC.parseReply({ content: [{ type: 'text', text: 'I can’t see any chips here.' }] }, chips), null);
  assert.equal(CC.parseReply({ content: 'nope' }, chips), null);
  assert.equal(CC.parseReply(null, chips), null);
});

test('API errors map to what the page can act on', () => {
  assert.equal(CC.apiFailure(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }).code, 'rate_limited');
  assert.equal(CC.apiFailure(529, { type: 'error', error: { type: 'overloaded_error' } }).code, 'rate_limited');
  assert.equal(CC.apiFailure(401, { type: 'error', error: { type: 'authentication_error' } }).code, 'off');
  assert.equal(CC.apiFailure(413, null).code, 'too_big');
  assert.equal(CC.apiFailure(500, { type: 'error', error: { type: 'api_error' } }).code, 'upstream');
  assert.equal(CC.apiFailure(400, { type: 'error', error: { type: 'invalid_request_error' } }).status, 502);
});

test('countChips: off without a key, sends the documented headers, and never throws', async () => {
  assert.equal((await CC.countChips({ image: b64, chips }, {})).body.code, 'off');
  const seen = [];
  const ok = async (url, init) => { seen.push({ url, init }); return json(reply('{"counts":[{"color":"Red","count":"5","confidence":90},{"color":"teal","count":2}]}')); };
  const r = await CC.countChips({ image: b64, mediaType: 'image/png', chips }, { apiKey: 'k', fetch: ok });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result, { counts: { red: 5 }, conf: { red: 0.9 }, unknown: 2, notes: '' });
  assert.equal(seen[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen[0].init.headers['anthropic-version'], CC.API_VERSION);
  assert.equal(JSON.parse(seen[0].init.body).model, CC.DEFAULT_MODEL);

  assert.equal((await CC.countChips({ image: b64, chips: [] }, { apiKey: 'k', fetch: ok })).body.code, 'bad_request');
  assert.equal((await CC.countChips({ image: '!!', chips }, { apiKey: 'k', fetch: ok })).body.code, 'bad_image');
  assert.equal((await CC.countChips(null, { apiKey: 'k', fetch: ok })).status, 400);
  const limited = async () => json({ type: 'error', error: { type: 'rate_limit_error', message: 'x' } }, 429);
  assert.deepEqual((await CC.countChips({ image: b64, chips }, { apiKey: 'k', fetch: limited })).status, 429);
  const down = async () => { throw new TypeError('fetch failed'); };
  assert.equal((await CC.countChips({ image: b64, chips }, { apiKey: 'k', fetch: down })).status, 502);
  const html = async () => new Response('<html>gateway</html>', { status: 502 });
  assert.equal((await CC.countChips({ image: b64, chips }, { apiKey: 'k', fetch: html })).body.code, 'upstream');
  const chatty = async () => json(reply('Sorry, the photo is too dark to count.'));
  assert.equal((await CC.countChips({ image: b64, chips }, { apiKey: 'k', fetch: chatty })).status, 422);
});
