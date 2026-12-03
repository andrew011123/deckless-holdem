/* Browser smoke test that also writes the README screenshots to docs/.
   Starts the server in-process, then drives headless Chromium: a host table, four phones, one full hand,
   a counted stack for one player, and the chip counter's photo flow. Exits non-zero on any failed check
   or browser console error.

   npx playwright install chromium   (once), or CHROME_PATH=/path/to/chrome npm run screenshots */
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createApp } = require('../server/app.js');
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');

/* A stand-in for the Anthropic Messages API so the photo flow runs without a key. */
const counts = [['White', 14, 0.95], ['Red', 9, 0.9], ['Blue', 6, 0.55], ['Green', 4, 0.9], ['Black', 3, 0.92]];
const fakeClaude = async () => new Response(JSON.stringify({
  model: 'stand-in', stop_reason: 'end_turn',
  content: [{ type: 'text', text: JSON.stringify({ counts: counts.map(([color, count, confidence]) => ({ color, count, confidence })), notes: 'The blue stack is partly behind the red one.' }) }]
}), { status: 200, headers: { 'content-type': 'application/json' } });

const app = createApp({ apiKey: 'stand-in', fetch: fakeClaude });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.server.address().port}`;
const errors = [], failures = [];
const check = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failures.push(msg); };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
async function page(tag, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('console', m => { if (m.type() === 'error') errors.push(`${tag}: ${m.text()}`); });
  p.on('pageerror', e => errors.push(`${tag}: ${e.message}`));
  return p;
}
const shot = (p, name, opts) => p.screenshot(Object.assign({ path: path.join(OUT, name) }, opts || {}));
const settle = p => p.evaluate(() => document.fonts.ready.then(() => new Promise(r => setTimeout(r, 150))));

try {
  /* home and a new table */
  const host = await page('host');
  await host.goto(base);
  await settle(host);
  await shot(host, 'home.png');
  await host.click('text=Host a table');
  await host.click('button:has-text("Open table")');
  await host.waitForFunction(() => /^[A-Z]{4}$/.test(document.querySelector('.felt .code')?.textContent || ''));
  const code = (await host.textContent('.felt .code')).trim();
  check(true, `host opened table ${code}`);

  /* four phones join through the #CODE link */
  const names = ['Ana', 'Ben', 'Cy', 'Dee'];
  const phones = {};
  for (const name of names) {
    const p = await page(name, true);
    await p.goto(`${base}/#${code}`);
    check((await p.inputValue('#jCode')) === code, `${name}: the link fills in the code`);
    await p.fill('#jName', name);
    await p.click('button:has-text("Join table")');
    await p.waitForSelector('text=Waiting for the host to deal');
    phones[name] = p;
  }
  await host.waitForFunction(n => document.querySelectorAll('.seat').length === n, names.length);
  check(true, 'four phones are seated at the table');

  await host.click('text=Deal first hand');
  const hands = {};
  for (const [name, p] of Object.entries(phones)) {
    await p.waitForSelector('#hand');
    hands[name] = await p.$$eval('#hand .cd:not(.back)', els => els.map(e => e.getAttribute('aria-label')));
  }
  const all = Object.values(hands).flat();
  check(all.length === 8 && new Set(all).size === 8, 'each phone has two cards, all different');
  check((await host.$$('.seat .hole .cd:not(.back)')).length === 0, 'the table shows only card backs');
  for (const [name, p] of Object.entries(phones)) {
    const faces = await p.$$('.rows .hole .cd:not(.back)');
    check(faces.length === 0, `${name} sees no one else's cards`);
  }

  /* play: one raise preflop, then call or check down; pictures on the flop */
  const actor = async () => { for (const [n, p] of Object.entries(phones)) if (await p.$('.acts:not(.wait)')) return [n, p]; return [null, null]; };
  let raised = false, pictured = false;
  for (let guard = 0; guard < 200 && !(await host.$('.felt .res')); guard++) {
    const [n, p] = await actor();
    if (!p) { await host.waitForTimeout(100); continue; }
    const board = await host.$$eval('.felt .board .cd:not(.slot)', els => els.length);
    if (board === 3 && !pictured) {
      await settle(host);
      await shot(host, 'table.png');
      await p.dispatchEvent('#hand', 'pointerdown');
      await p.waitForTimeout(350);
      await shot(p, 'phone.png');
      await p.dispatchEvent('#hand', 'pointercancel');
      pictured = true;
    }
    if (!raised) {
      await p.click('.a-raise');
      await p.click('.quick button:nth-child(2)');
      await p.click('#raiseGo');
      raised = true;
    } else {
      await p.click('.a-call');
    }
    await p.waitForTimeout(120);
  }
  check(pictured, 'took the table and phone pictures on the flop');
  await host.waitForSelector('.felt .res');
  check(true, 'the hand reached a result: ' + (await host.textContent('.felt .res')).trim());
  await settle(host);
  await shot(host, 'result.png');
  const stacks = await phones.Ana.$$eval('.rows .sk', els => els.reduce((t, e) => t + Number(e.textContent.replace(/,/g, '')), 0));
  check(stacks === 4000, `chips are conserved (${stacks})`);

  /* the host counts a pile of real chips for Ana and uses it as her stack */
  await host.click('.dock button:has-text("Table")');
  await host.click('.plist li:has-text("Ana") button:has-text("Count chips")');
  await host.waitForSelector('#rkUse');
  await host.fill('#rkc-black', '12');
  await host.fill('#rkc-green', '2');
  check((await host.textContent('#rkUse')).trim() === 'Use 1,250 as Ana’s stack', 'the counter offers the total as Ana’s stack');
  await host.click('#rkUse');
  await host.waitForFunction(() => document.querySelector('.plist li')?.textContent.includes('1,250 chips'));
  await phones.Ana.waitForFunction(() => document.querySelector('.me')?.textContent.includes('1,250'));
  check(true, 'Ana’s phone shows her counted stack');
  await host.click('text=Done');

  /* chip counter on its own, with a photo */
  const cc = await page('chips', true);
  await cc.goto(base);
  await cc.click('text=Count chips');
  await cc.waitForFunction(() => document.querySelector('#rkTakeL')?.getAttribute('aria-disabled') === 'false');
  await cc.click('#rkExClear');
  const photo = await cc.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 480;
    const g = c.getContext('2d');
    g.fillStyle = '#7a1328'; g.fillRect(0, 0, 640, 480);
    [['#f2f1ec', 14], ['#d3263a', 9], ['#2457c5', 6], ['#1f9a4d', 4], ['#1d1d20', 3]].forEach(([col, n], i) => {
      for (let k = 0; k < n; k++) { g.fillStyle = col; g.beginPath(); g.ellipse(80 + i * 120, 420 - k * 18, 46, 14, 0, 0, Math.PI * 2); g.fill(); }
    });
    return c.toDataURL('image/png').split(',')[1];
  });
  await cc.setInputFiles('#rkLib', { name: 'chips.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
  await cc.waitForFunction(() => document.querySelector('#rkPhotos')?.textContent.includes('chips, $'));
  const total = (await cc.textContent('#rkTotal')).trim();
  check(total === '$519', `photo count fills in the total (${total})`);
  check(await cc.isVisible('.rk-row[data-id="blue"] .rk-flag'), 'a low-confidence colour is flagged');
  await settle(cc);
  await shot(cc, 'chips.png');
  const wide = await cc.evaluate(() => document.documentElement.scrollWidth);
  check(wide <= 390, `no sideways scroll on a 390px phone (${wide})`);

  /* pass-and-play: one device, no server round trips */
  const lp = await page('local', true);
  await lp.goto(base);
  await lp.click('text=Pass-and-play');
  await lp.fill('#nm0', 'Eve'); await lp.fill('#nm1', 'Finn'); await lp.fill('#nm2', 'Gus');
  await lp.click('button:has-text("Seat players")');
  await lp.click('text=Deal first hand');
  for (let guard = 0; guard < 120 && !(await lp.$('.res')); guard++) {
    if (await lp.$('.sheet:not([hidden]) .cover')) { await lp.click('.cover .btn.pri'); continue; }
    if (await lp.$('.sheet:not([hidden]) .a-call')) { await lp.click('.sheet .a-call'); continue; }
    const open = await lp.$('.dock .btn.pri:has-text("to act")');
    if (open) { await open.click(); continue; }
    await lp.waitForTimeout(80);
  }
  check(!!(await lp.$('.res')), 'a pass-and-play hand plays to a result');
  const saved = await lp.evaluate(() => JSON.parse(localStorage.getItem('dk.host')).G.seats.reduce((t, s) => t + s.stack, 0));
  check(saved === 3000, `pass-and-play conserves chips (${saved})`);
} catch (e) {
  failures.push(String(e && e.stack || e));
  console.error(e);
} finally {
  await browser.close();
  await app.close();
}
if (errors.length) console.log('\nbrowser errors:\n' + errors.join('\n'));
console.log(`\n${failures.length || errors.length ? 'FAILED' : 'passed'}; screenshots in docs/`);
process.exit(failures.length || errors.length ? 1 : 0);
