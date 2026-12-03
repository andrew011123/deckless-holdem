'use strict';
/* POST /api/count-chips: send one photo to the Claude Messages API and map the reply onto the player's chip colours. */
const ChipLogic = require('../shared/chiplogic.js');

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21';
const DEFAULT_MODEL = 'claude-opus-5-5';
const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_BASE64 = 10 * 1024 * 1024; /* the Claude API's per-image limit, base64-encoded */

/* Accept raw base64 or a data: URL. Returns { data, type } or { error, status }. */
function parseImage(image, mediaType) {
  let data = typeof image === 'string' ? image : '';
  let type = mediaType;
  const m = /^data:([^;,]+);base64,/i.exec(data);
  if (m) { type = m[1]; data = data.slice(m[0].length); }
  data = data.replace(/\s+/g, '');
  type = String(type || 'image/jpeg').toLowerCase();
  if (!MEDIA_TYPES.has(type)) return { error: 'Send a JPEG, PNG, WebP or GIF photo.', status: 415 };
  if (!data) return { error: 'No photo was sent.', status: 400 };
  if (data.length > MAX_BASE64) return { error: 'That photo is too large.', status: 413 };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: 'The photo was not valid base64.', status: 400 };
  return { data, type };
}

function buildRequest(model, img, chips) {
  return {
    model,
    max_tokens: 8000,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: img.type, data: img.data } },
        { type: 'text', text: ChipLogic.buildPrompt(chips) }
      ]
    }]
  };
}

/* The answer's text blocks, in order. Thinking blocks and anything else are skipped. */
function replyText(body) {
  if (!body || !Array.isArray(body.content)) return '';
  return body.content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
}
function parseReply(body, chips) {
  if (!body || body.stop_reason === 'refusal') return null;
  return ChipLogic.mapCounts(replyText(body), chips);
}

/* Turn an API failure into something the page can act on. */
function apiFailure(status, body) {
  const type = body && body.error && body.error.type;
  if (status === 429 || status === 529 || type === 'rate_limit_error' || type === 'overloaded_error') return { status: 429, code: 'rate_limited', error: 'Photo counting is busy. Wait a minute, then retry.' };
  if (status === 401 || status === 403 || type === 'authentication_error' || type === 'permission_error') return { status: 503, code: 'off', error: 'The server’s Anthropic API key was refused.' };
  if (status === 413 || type === 'request_too_large') return { status: 413, code: 'too_big', error: 'That photo is too large.' };
  return { status: 502, code: 'upstream', error: 'Claude could not count this photo. Retry or count by hand.' };
}

/* Returns { status, body } for the HTTP response. Never throws. */
async function countChips(input, opts) {
  const { apiKey, model = DEFAULT_MODEL, fetch = globalThis.fetch, timeoutMs = 90000 } = opts || {};
  if (!apiKey) return { status: 503, body: { code: 'off', error: 'Photo counting is off: this server has no ANTHROPIC_API_KEY.' } };
  input = input && typeof input === 'object' ? input : {};
  const chips = ChipLogic.cleanChips(input.chips);
  if (!chips.length) return { status: 400, body: { code: 'bad_request', error: 'Send at least one chip color.' } };
  const img = parseImage(input.image, input.mediaType);
  if (img.error) return { status: img.status, body: { code: 'bad_image', error: img.error } };
  let res, body;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': API_VERSION, 'content-type': 'application/json' },
      body: JSON.stringify(buildRequest(model, img, chips)),
      signal: AbortSignal.timeout(timeoutMs)
    });
    body = await res.json().catch(() => null);
  } catch (e) {
    return { status: 502, body: { code: 'upstream', error: 'Could not reach Claude. Retry or count by hand.' } };
  }
  if (!res.ok) { const f = apiFailure(res.status, body); return { status: f.status, body: { code: f.code, error: f.error } }; }
  const result = parseReply(body, chips);
  if (!result) return { status: 422, body: { code: 'unreadable', error: 'The count didn’t come back readable. Retry or count by hand.' } };
  return { status: 200, body: { result, model: (body && body.model) || model } };
}

module.exports = { API_URL, API_VERSION, DEFAULT_MODEL, MAX_BASE64, parseImage, buildRequest, replyText, parseReply, apiFailure, countChips };
