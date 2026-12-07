// Real-Chromium checks: loads this folder as an unpacked extension and runs it on mocked chat.deepseek.com pages.
// Required by the default test suite; missing Playwright or Chromium is a test failure.
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { pathToFileURL } = require('node:url');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.error('FAIL e2e: Playwright is not installed. Run `npm ci` first.'); process.exit(1); }

const EXT = path.join(__dirname, '..');
const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8').trim();
const openHTML = fx('reasoning-open.html');
const closedHTML = fx('reasoning-closed.html');

async function launch(width, height, extra) {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'dck-')), {
    headless: false, acceptDownloads: true,
    args: ['--headless=new', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT, '--no-sandbox'],
    viewport: { width, height }, ...(extra || {}),
  });
  return ctx;
}
async function open(ctx, html, url) {
  await ctx.route('https://chat.deepseek.com/**', (r) => r.fulfill({ contentType: 'text/html', body: html }));
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.errs = errs;
  await p.goto(url || 'https://chat.deepseek.com/a/chat/s/1');
  await p.waitForSelector('#dck-fab');
  return p;
}
const settingsTab = async (p, section) => {
  await p.click('#dck-fab');
  await p.click('[role=tab]:has-text("Settings")');
  await p.locator('.dck-acchead:has-text("' + section + '")').click();
};
const allChecks = (p) => p.locator('.dck-diagtoggle').first().click(); // Diagnostics folds the OK rows
const toggle = (p, row) => p.locator('.dck-setrow:has-text("' + row + '") .dck-switch').click();
const close = (p) => p.click('#dck-drawer [aria-label="Close panel"]');
const ok = (m) => console.log('ok  ' + m);

// ---------- code blocks: header buttons, ZIP, collapse, line numbers, no floating bar
const long = Array.from({ length: 30 }, (_, i) => 'line ' + (i + 1)).join('\n');
const btn = (t) => `<div role="button" class="sb"><svg width="12" height="12"><rect width="12" height="12"/></svg><span class="lb">${t}</span></div>`;
const blk = (lang, code) => `<div class="cb" style="margin:14px 0;border:1px solid #444;background:#222;color:#eee"><div style="display:flex;align-items:center;padding:8px 12px"><span>${lang}</span><div class="acts" style="margin-left:auto;display:flex;gap:16px">${btn('Copy')}${btn('Download')}</div></div><pre style="margin:0;padding:12px;white-space:pre-wrap"><code class="language-${lang}">${code}</code></pre></div>`;
// the real site puts no language class on the code element: the language is only the header label
const plainBlk = (lang, code) => `<div class="cb" style="margin:14px 0;border:1px solid #444;background:#222;color:#eee"><div style="display:flex;align-items:center;padding:8px 12px"><span>${lang}</span><div class="acts" style="margin-left:auto;display:flex;gap:16px">${btn('Copy')}${btn('Download')}</div></div><pre style="margin:0;padding:12px;white-space:pre-wrap">${code}</pre></div>`;
const noHeader = '<pre id="nohead" style="margin:12px 0;padding:12px">plain block without a header</pre>';

async function codeBlocks() {
  const ctx = await launch(1000, 900);
  const p = await open(ctx, `<body style="background:#111;color:#eee;width:560px">${blk('html', '&lt;h1&gt;Hi&lt;/h1&gt;')}${blk('python', long)}${plainBlk('python', 'print(1)')}${noHeader}<div style="position:fixed;left:200px;right:200px;bottom:30px;height:90px;border-radius:20px;background:#2b2b2e"><textarea style="width:90%"></textarea><div role="button" aria-label="Send"><svg></svg></div></div></body>`);
  await p.waitForSelector('[data-dck-act]');
  const acts = () => p.evaluate(() => Array.from(document.querySelectorAll('.cb')).map((cb) => Array.from(cb.querySelectorAll('.acts > div')).map((n) => n.textContent.trim()).join(',')));
  assert.deepStrictEqual(await acts(), ['+ ZIP,Copy,Download', 'Expand (30 lines),+ ZIP,Copy,Download', '+ ZIP,Copy,Download']);
  ok('buttons sit before Copy and Download; a 1-line block has no Collapse; a 30-line block starts collapsed and says so');
  assert.strictEqual(await p.locator('#nohead [data-dck-act]').count(), 0);
  assert.strictEqual(await p.locator('#dck-codebar').count(), 0);
  await p.hover('#nohead');
  await p.waitForTimeout(500);
  assert.strictEqual(await p.locator('#dck-codebar').count(), 0, 'no floating bar on hover');
  ok('a block with no header gets nothing (no floating bar)');
  const muts = await p.evaluate(() => new Promise((res) => { let n = 0; const o = new MutationObserver((r) => { n += r.length; }); o.observe(document.body, { subtree: true, childList: true, characterData: true }); setTimeout(() => { o.disconnect(); res(n); }, 800); }));
  assert.ok(muts < 5, 'idle mutations: ' + muts);
  ok('idle page is quiet (' + muts + ' mutations)');
  const second = p.locator('.cb').nth(1);
  const folded = () => p.evaluate(() => document.querySelectorAll('pre')[1].hasAttribute('data-dck-collapsed'));
  assert.ok(await folded(), 'a block over 20 lines starts collapsed on a new install');
  await second.locator('[data-dck-act=collapse]').click();
  assert.ok(!(await folded()));
  assert.ok((await acts())[1].startsWith('Collapse'));
  await p.waitForTimeout(300);
  assert.ok(!(await folded()), 'a block you opened stays open');
  await second.locator('[data-dck-act=collapse]').click();
  assert.ok(await folded());
  assert.ok((await acts())[1].startsWith('Expand (30 lines)'));
  ok('collapse and expand');
  await p.locator('.cb').nth(0).locator('[data-dck-act=zip]').click();
  await p.locator('.cb').nth(2).locator('[data-dck-act=zip]').click();
  assert.ok((await acts())[0].startsWith('Added'));
  assert.ok((await p.locator('#dck-zipchip').innerText()).includes('Download ZIP (2)'));
  // the pill must not cover the message box or its toolbar
  const overlap = await p.evaluate(() => {
    const z = document.getElementById('dck-zipchip').getBoundingClientRect();
    const ta = document.querySelector('textarea');
    let box = ta; for (let i = 0; i < 3 && box.parentElement && box.parentElement !== document.body; i++) box = box.parentElement;
    const b = box.getBoundingClientRect();
    return z.bottom > b.top && z.top < b.bottom && z.right > b.left && z.left < b.right;
  });
  assert.ok(!overlap, 'ZIP pill overlaps the message box');
  const [z] = await Promise.all([p.waitForEvent('download'), p.click('#dck-zipchip >> text=Download ZIP')]);
  const zp = path.join(os.tmpdir(), 'dck-test-' + Date.now() + '.zip');
  await z.saveAs(zp);
  const bytes = fs.readFileSync(zp);
  assert.strictEqual(bytes.readUInt32LE(0), 0x04034b50, 'zip signature');
  const names = bytes.toString('latin1');
  assert.ok(/snippet-1\.html/.test(names), 'html block keeps .html: ' + names.replace(/[^\x20-\x7e]/g, '.').slice(0, 200));
  assert.ok(/snippet-3\.py/.test(names), 'a python block whose language is only in the header label keeps .py: ' + names.replace(/[^\x20-\x7e]/g, '.').slice(0, 200));
  fs.unlinkSync(zp);
  assert.ok(!(await p.locator('#dck-zipchip').isVisible()));
  ok('ZIP of two blocks downloads and the chip clears');
  // diagnostics reflect the probe
  await settingsTab(p, 'Diagnostics');
  const diag = await p.locator('#dck-drawer').innerText();
  assert.ok(/1 problem found/.test(diag) && /Code block headers/.test(diag) && /4 code block\(s\), 3 with a Copy button found/.test(diag), diag);
  assert.ok(!/Reasoning blocks/.test(diag), 'problems show first; the OK rows are folded until asked for');
  await allChecks(p);
  assert.ok(/Other checks/.test(await p.locator('#dck-drawer').innerText()) && /Reasoning blocks/.test(await p.locator('#dck-drawer').innerText()));
  ok('Diagnostics: problem shown first with the OK rows folded, then expandable'); ok('Diagnostics reports 3 of 4 blocks with a header');
  assert.strictEqual(p.errs.length, 0, p.errs.join(';'));
  await ctx.close();
}

async function lineNumbers() {
  const K = (c, t) => `<span class="token ${c}">${t}</span>`;
  const lines = [`<span>${K('keyword', 'import')} time${K('punctuation', ',')} functools</span>`, '<span></span>',
    `<span>${K('keyword', 'def')} ${K('function', 'retry')}()</span>`,
    `<span>        x = "${'a very long string that has to wrap across several rows '.repeat(5)}"</span>`];
  for (let i = 0; i < 5; i++) lines.push(`<span>    row${i}</span>`);
  const PAGE = `<body style="background:#1c1c1e;color:#ddd;width:520px;padding:20px"><textarea></textarea><div class="md-code-block"><div class="md-code-block-banner-wrap" style="display:flex;padding:8px 12px"><span>python</span><div style="margin-left:auto;display:flex;gap:16px"><div role="button"><svg width="12" height="12"></svg><span>Copy</span></div><div role="button"><span>Download</span></div></div></div><pre style="font:13px/20px monospace;white-space:pre-wrap;word-break:break-all;padding:16px;margin:0">${lines.join('\n')}</pre></div></body>`;
  const ctx = await launch(640, 700);
  const p = await open(ctx, PAGE);
  await p.waitForSelector('[data-dck-act]');
  const sel = () => p.evaluate(() => { const pre = document.querySelector('pre'); const r = document.createRange(); r.selectNodeContents(pre); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString(); });
  const numbered = () => p.evaluate(() => document.querySelector('pre').hasAttribute('data-dck-lines'));
  assert.ok(await numbered(), 'line numbers are on for a new install');
  const on = await sel();
  await settingsTab(p, 'Code blocks');
  await toggle(p, 'Line numbers');
  await p.waitForTimeout(200);
  await close(p);
  assert.ok(!(await numbered()), 'the switch turns them off');
  assert.strictEqual(await sel(), on, 'selected text identical with numbers on and off');
  assert.ok(!/^\d+$/m.test(on));
  ok('line numbers on by default: selection and copy text unchanged, blank lines kept');
  await ctx.close();
}

async function fab() {
  const ctx = await launch(1000, 700);
  const p = await open(ctx, '<body style="background:#151517;color:#eee"><textarea></textarea></body>');
  const box = () => p.locator('#dck-fab').boundingBox();
  const drawerOpen = () => p.evaluate(() => document.getElementById('dck-drawer').classList.contains('open'));
  let b = await box();
  assert.strictEqual(Math.round(b.x + b.width), 1000, 'docked on the right edge');
  await p.mouse.move(b.x + 10, b.y + 10); await p.mouse.down(); await p.mouse.move(400, 300, { steps: 8 }); await p.mouse.move(120, 210, { steps: 8 }); await p.mouse.up();
  b = await box();
  assert.ok(b.x < 20 && !(await drawerOpen()), 'drag docks left without opening the drawer');
  await p.reload(); await p.waitForSelector('#dck-fab');
  b = await box();
  assert.ok(b.x < 20, 'position survives a reload');
  await p.click('#dck-fab');
  assert.ok(await drawerOpen());
  await p.click('#dck-drawer [aria-label="Close panel"]');
  await settingsTab(p, 'Messages');
  await p.click('button:has-text("Reset"):not(:has-text("all"))');
  await close(p);
  b = await box();
  assert.strictEqual(Math.round(b.x + b.width), 1000, 'reset puts it back on the right');
  await p.click('#dck-fab');
  assert.ok(!(await p.locator('#dck-fab').isVisible()), 'right-docked button hides while the drawer is open');
  ok('Kit button: drag, dock, persist, reset');
  await ctx.close();
}

async function streamingCopy() {
  const b = (t) => `<div role="button" class="sb off" aria-disabled="true"><svg width="12" height="12"></svg><span class="lb">${t}</span></div>`;
  const PAGE = `<style>.sb{color:#ddd;cursor:pointer}.sb.off{color:#666;cursor:not-allowed}</style><body style="background:#1c1c1e;color:#ddd;width:520px"><textarea></textarea><div class="md-code-block"><div style="display:flex;padding:8px 12px"><span>python</span><div class="acts" style="margin-left:auto;display:flex;gap:16px">${b('Copy')}${b('Download')}</div></div><pre><span>a</span>\n<span>b</span>\n<span>c</span>\n<span>d</span></pre></div></body>`;
  const ctx = await launch(640, 260);
  const p = await open(ctx, PAGE);
  await p.waitForSelector('[data-dck-act]');
  const cursors = () => p.evaluate(() => Array.from(document.querySelectorAll('.acts > div')).map((n) => getComputedStyle(n).cursor));
  assert.ok((await cursors()).every((c) => c === 'not-allowed'), 'copies mirror the dimmed state while streaming');
  await p.evaluate(() => document.querySelectorAll('.acts > .sb:not([data-dck-act])').forEach((n) => { n.classList.remove('off'); n.removeAttribute('aria-disabled'); }));
  await p.waitForTimeout(500);
  assert.ok((await cursors()).every((c) => c === 'pointer'), 'and become normal when the site finishes');
  ok('our buttons follow the site Copy button (streaming then finished)');
  await ctx.close();
}

async function toolbarChips() {
  const ic = '<svg width="14" height="14"><rect width="14" height="14" fill="#999"/></svg>';
  const sb = (t) => `<div role="button" class="sb"><div style="width:14px;height:14px;margin-right:6px;display:flex">${ic}</div><span class="lb">${t}</span></div>`;
  const PAGE = (bw) => `<style>.sb{display:flex;align-items:center;color:#ddd;font-size:13px}.pill{border:1px solid #3b5bdb;border-radius:999px;padding:6px 12px;display:flex}</style>
<body style="background:#151517;color:#ddd;margin:0;padding:20px"><div style="width:760px"><div class="md-code-block"><div style="display:flex;padding:8px 12px"><span>html</span><div class="acts" style="margin-left:auto;display:flex;gap:22px">${sb('Copy')}${sb('Download')}</div></div><pre><span>a</span>\n<span>b</span>\n<span>c</span>\n<span>d</span></pre></div>
<div id="box" style="border-radius:20px;background:#2b2b2e;padding:16px;width:${bw}px"><textarea style="width:100%;background:none;border:0;color:#ddd"></textarea><div style="display:flex;justify-content:space-between;margin-top:20px"><div id="left" style="display:flex;gap:12px"><div class="pill" role="button"><span>DeepThink</span></div><div class="pill" role="button"><span>Search</span></div></div><div>attach send</div></div></div></div></body>`;
  for (const [w, inToolbar] of [[1000, true], [620, false]]) {
    const ctx = await launch(w, 520);
    const p = await open(ctx, PAGE(inToolbar ? 700 : 500)); // a box under 560px wide keeps the chips above it
    await p.waitForSelector('[data-dck-act]');
    await p.waitForTimeout(900);
    const where = await p.evaluate(() => ({ inToolbar: !!document.getElementById('dck-chips').closest('#left'), inline: document.getElementById('dck-chips').classList.contains('inline') }));
    assert.strictEqual(where.inToolbar, inToolbar, 'width ' + w);
    assert.strictEqual(where.inline, inToolbar);
    if (w === 1000) {
      // header buttons keep the same icon-to-text rhythm as the site's own
      const gaps = await p.evaluate(() => Array.from(document.querySelectorAll('.acts > div')).map((n) => { const a = n.querySelector('svg').getBoundingClientRect(); const l = n.querySelector('.lb') || n; return Math.round(l.getBoundingClientRect().left - a.right); }));
      assert.ok(Math.max.apply(null, gaps) - Math.min.apply(null, gaps) <= 2, 'icon gaps even: ' + gaps);
      await settingsTab(p, 'Messages');
      await toggle(p, 'Chips in the toolbar');
      await p.waitForTimeout(700);
      assert.ok(await p.evaluate(() => getComputedStyle(document.getElementById('dck-chips')).display === 'none'));
      await p.reload(); await p.waitForSelector('#dck-fab'); await p.waitForTimeout(900);
      assert.ok(await p.evaluate(() => { const c = document.getElementById('dck-chips'); return !c || getComputedStyle(c).display === 'none'; }), 'stays off after reload');
    }
    await ctx.close();
  }
  // no toolbar at all: chips go above the box and Diagnostics says so
  const ctx = await launch(1000, 520);
  const p = await open(ctx, '<body style="background:#151517;margin:0"><div style="height:300px"></div><div style="border-radius:20px;background:#2b2b2e;padding:16px;width:700px"><textarea style="width:100%"></textarea></div></body>');
  await p.waitForTimeout(900);
  assert.ok(await p.evaluate(() => document.getElementById('dck-chips').parentElement === document.body));
  await settingsTab(p, 'Diagnostics');
  await allChecks(p);
  const txt = await p.locator('#dck-drawer').innerText();
  assert.ok(/Toolbar pills/.test(txt) && /0 found/.test(txt) && /above the message box/.test(txt), txt);
  ok('chips: toolbar when wide, above when narrow or no toolbar; Diagnostics says which');
  await ctx.close();
}

// ---------- visuals: chart and viz blocks become cards
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function fence(lang, code, busy) {
  const spans = code.split('\n').map((l) => `<span>${esc(l)}</span>`).join('\n');
  const dis = busy ? ' aria-disabled="true" style="opacity:.4;cursor:not-allowed"' : '';
  return `<div class="md-code-block"><div class="md-code-block-banner-wrap" style="display:flex;padding:8px 12px"><span>${lang}</span><div class="acts" style="margin-left:auto;display:flex;gap:16px"><div role="button"${dis}><svg width="12" height="12"></svg><span>Copy</span></div><div role="button"><svg width="12" height="12"></svg><span>Download</span></div></div></div><pre>${spans}</pre></div>`;
}
const CHART = JSON.stringify({ type: 'bar', title: 'Monthly API usage', subtitle: 'Calls in thousands', labels: ['Jan', 'Feb', 'Mar'], series: [{ name: 'Calls', values: [12, 19, 15] }] }, null, 1);
const WIDGET = '<div class="v-card"><div class="v-title">Counter</div><button id="inc">Add</button> <span id="n" class="v-stat">0</span> <button id="self">Navigate frame</button><div style="height:300px"></div></div>\n<script>var n=0;document.getElementById("inc").onclick=function(){n++;document.getElementById("n").textContent=n};document.getElementById("self").onclick=function(){window.location.href="about:blank"}</script>';
const BROKEN = '<div>x</div><script>throw new Error("boom")</script>';
const visPage = (inner, bg) => `<body style="background:${bg || '#151517'};color:#eee;margin:0"><div style="width:700px;padding:20px">${inner}</div><div style="border-radius:20px;background:#2b2b2e;padding:16px;width:700px;margin:20px"><textarea style="width:100%"></textarea><div role="button" aria-label="Send"><svg></svg></div></div></body>`;

async function smarterInteractions() {
  const ctx = await launch(1000, 900);
  try {
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://chat.deepseek.com' });
    const send = fx('send-button.html');
    const stop = fx('stop-button.html');
    const longCaption = Array.from({ length: 100 }, (_, i) => 'and' + (i + 1)).join(' ');
    const good = JSON.stringify([{ label: 'Want to compare prices?', query: 'Compare the prices', button: 'Continue' }, 'compare the prices', '<b>Show a worked example</b>', { label: 'Explore alternatives?', query: 'Compare other options', button: longCaption }]);
    const tag = 'dck-followups';
    const row = (name, value) => `<tr><td>${name}</td><td>${value}</td></tr>`;
    const table = `<div class="ds-scroll-area" style="max-width:240px;overflow:auto"><table style="min-width:420px"><thead><tr><th>Label</th><th>Price</th></tr></thead><tbody>${row('Plan 10', '10')}${row('Plan 2', '-2')}${row('Alpha', '1,200')}</tbody></table></div>`;
    const ask = fence('ask', JSON.stringify({ questions: [{ question: 'How many people?', type: 'text' }] }));
    const mock = `<body style="padding:16px;max-width:760px"><div id="history">
      <div class="ds-message" data-message-id="bad"><div class="ds-markdown">${fence(tag, '{broken JSON')}</div></div>
      <div class="ds-message" data-message-id="used"><div class="ds-markdown">${fence(tag, '["List the tradeoffs"]')}</div></div>
      <div class="ds-message ds-message--user" data-message-author-role="user">List the tradeoffs</div>
      <div class="ds-message" data-message-id="current"><div class="ds-markdown">${table}${ask}<div id="suggestion">${fence(tag, '["Compare', true)}</div><p>Final response text</p></div></div>
      </div><div id="composer"><textarea style="width:100%"></textarea><div id="action">${stop}</div></div>
      <script>
        window.submitted = [];
        const textarea = document.querySelector('textarea');
        textarea.addEventListener('keydown', event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          if (window.ignoreSend) return;
          const text = textarea.value;
          window.submitted.push(text);
          setTimeout(() => { textarea.value = ''; }, 400);
        });
      </script></body>`;
    const p = await open(ctx, mock);
    const reply = p.locator('[data-message-id=current]');
    const currentChips = reply.locator('.dck-followups button');
    const setReply = (html, busy) => p.evaluate(({ html, action }) => {
      document.querySelector('#suggestion').innerHTML = html;
      document.querySelector('#action').innerHTML = action;
    }, { html, action: busy ? stop : send });
    await p.locator('[data-message-id=used] .dck-followups button').waitFor();
    assert.ok(await p.locator('[data-message-id=used] .dck-followups button').isDisabled());
    assert.ok(await p.locator('[data-message-id=bad] pre').isVisible(), 'invalid protocol is left as a native block');
    await reply.locator('.dck-vis[data-kind=ask] textarea').waitFor();
    await setReply(fence(tag, good), true);
    // Even fully parseable output remains inactive while the composer is still generating.
    await p.waitForTimeout(850);
    assert.equal(await currentChips.count(), 0);
    assert.equal(await reply.locator('.dck-table-actions').count(), 0);
    await p.locator('#action').evaluate((el, html) => { el.innerHTML = html; }, send);
    await currentChips.first().waitFor();
    assert.deepEqual(await currentChips.allTextContents(), ['Continue', 'Send', longCaption]);
    assert.deepEqual(await reply.locator('.dck-followup-label').allTextContents(), ['Want to compare prices?', '<b>Show a worked example</b>', 'Explore alternatives?']);
    assert.equal(await currentChips.first().getAttribute('title'), 'Continue\nCompare the prices');
    assert.equal(await currentChips.last().getAttribute('title'), longCaption + '\nCompare other options');
    const buttonLayout = () => currentChips.evaluateAll(buttons => buttons.map(button => {
      const label = button.querySelector('.dck-followup-button-text');
      const style = getComputedStyle(label);
      const box = button.getBoundingClientRect();
      const row = button.parentElement.getBoundingClientRect();
      const lineHeight = parseFloat(style.lineHeight);
      const captionBox = label.getBoundingClientRect();
      const arrow = button.querySelector('.dck-followup-arrow');
      const arrowBox = arrow.getBoundingClientRect();
      return { arrowInset: arrowBox.left - box.left, arrowCenter: (arrowBox.top + arrowBox.bottom - box.top - box.bottom) / 2, arrowVisible: arrowBox.width > 0 && arrowBox.height > 0 && getComputedStyle(arrow, '::before').content !== 'none', arrowSeparate: arrowBox.right <= captionBox.left, captionInset: captionBox.left - box.left, captionWidth: captionBox.width, width: box.width, height: box.height, nowrap: style.whiteSpace === 'nowrap', ellipsis: style.textOverflow === 'ellipsis', clipped: label.scrollWidth > label.clientWidth, singleLine: label.scrollHeight <= Math.ceil(lineHeight) + 1, contained: box.left >= row.left - 1 && box.right <= row.right + 1 };
    }));
    const wide = await buttonLayout();
    assert.ok(wide.every(b => b.nowrap && b.ellipsis && b.singleLine && b.contained), 'button labels stay on one line');
    assert.ok(wide.every(b => b.width === wide[0].width && b.height === wide[0].height), 'button column stays aligned');
    const alignedArrows = items => items.every(b => b.arrowVisible && b.arrowSeparate && Math.abs(b.arrowInset - 10) < 1 && Math.abs(b.arrowCenter) < 1);
    assert.ok(alignedArrows(wide) && wide.every(b => Math.abs(b.captionInset - wide[0].captionInset) < 1 && Math.abs(b.captionWidth - wide[0].captionWidth) < 1), 'arrow stays anchored and caption area is consistent: ' + JSON.stringify(wide));
    assert.equal(wide[0].clipped, false, 'Continue fits at normal width');
    assert.equal(wide[1].clipped, false, 'legacy Send fits at normal width');
    assert.equal(wide[2].clipped, true, '100-word custom caption uses ellipsis');
    const followupCard = reply.locator('.dck-followups');
    await followupCard.evaluate(el => { el.style.maxWidth = '180px'; });
    const narrow = await buttonLayout();
    assert.ok(narrow.every(b => b.nowrap && b.singleLine && b.contained && b.width <= 90), 'narrow rows keep buttons on one line without overflow');
    assert.ok(alignedArrows(narrow) && narrow.every(b => Math.abs(b.captionInset - wide[0].captionInset) < 1), 'arrow keeps its inset on narrow rows: ' + JSON.stringify(narrow));
    await followupCard.evaluate(el => { el.style.removeProperty('max-width'); });
    ok('follow-up button captions fit or truncate on a single line at normal and narrow widths');
    assert.ok(!(await reply.locator('#suggestion pre').isVisible()), 'long valid captions hide the source fence');
    assert.equal(await currentChips.locator('b').count(), 0);
    assert.ok(await reply.locator('.dck-vis[data-kind=ask]').isVisible());
    assert.equal(await reply.evaluate(el => el.lastElementChild.className), 'dck-followups');

    await p.locator('#dck-fab').click();
    await p.getByRole('tab', { name: 'Prompts' }).click();
    await p.getByRole('button', { name: 'Edit Default prompt' }).click();
    await p.getByLabel('Prompt text').fill('Use this scheduled prompt.');
    await p.locator('.dck-item-overlay select').selectOption('always');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await close(p);

    const composer = p.locator('#composer textarea');
    await composer.fill('Keep my draft');
    await currentChips.first().click();
    assert.equal(await composer.inputValue(), 'Keep my draft');
    assert.deepEqual(await p.evaluate(() => window.submitted), []);
    await composer.fill('');
    await p.locator('#composer').evaluate(el => { const file = document.createElement('div'); file.dataset.testid = 'attachment-preview'; file.textContent = 'draft.txt'; el.prepend(file); });
    await currentChips.first().click();
    assert.equal(await composer.inputValue(), '');
    assert.deepEqual(await p.evaluate(() => window.submitted), []);
    await p.locator('[data-testid=attachment-preview]').evaluate(el => el.remove());
    await p.evaluate(() => { window.ignoreSend = true; });
    await currentChips.first().click();
    await p.waitForFunction(() => !document.querySelector('[data-message-id=current] .dck-followups button')?.disabled);
    assert.ok((await composer.inputValue()).endsWith('\n\nCompare the prices'));
    assert.deepEqual(await p.evaluate(() => window.submitted), []);
    await composer.fill('');
    await p.evaluate(() => { window.ignoreSend = false; });
    await currentChips.first().evaluate(el => { el.click(); el.click(); el.closest('.dck-followup-row').nextElementSibling.querySelector('button').click(); });
    await p.waitForFunction(() => !document.querySelector('#composer textarea').value);
    const submitted = await p.evaluate(() => window.submitted);
    assert.equal(submitted.length, 1);
    assert.match(submitted[0], /Instructions \(Default\):\nUse this scheduled prompt\./);
    assert.ok(submitted[0].endsWith('\n\nCompare the prices'));
    await currentChips.first().waitFor();
    assert.ok(await currentChips.first().isDisabled());
    await setReply(fence(tag, good), false);
    await currentChips.first().waitFor();
    assert.ok(await currentChips.first().isDisabled(), 'remount preserves the send guard');

    await setReply(fence(tag, '["Calculate break-even"', true), true);
    await currentChips.first().waitFor({ state: 'detached' });
    await setReply(fence(tag, '["Calculate break-even"]'), false);
    await reply.getByRole('button', { name: 'Calculate break-even' }).waitFor();
    assert.ok(await currentChips.first().isEnabled());
    assert.equal(await reply.locator('.dck-followups').count(), 1);
    await p.locator('#dck-fab').click();
    await p.locator('#dck-drawer').getByRole('button', { name: 'Visible', exact: true }).click();
    await close(p);
    await currentChips.first().click();
    assert.ok((await composer.inputValue()).endsWith('\n\nCalculate break-even'));
    assert.equal(await p.evaluate(() => window.submitted.length), 1, 'Visible mode stages due context for review');
    await composer.fill('');
    assert.ok(await currentChips.first().isEnabled(), 'abandoned context review does not consume the offer');
    await currentChips.first().click();
    assert.ok((await composer.inputValue()).endsWith('\n\nCalculate break-even'));
    await composer.press('Enter');
    await p.waitForFunction(() => window.submitted.length === 2);
    await p.waitForFunction(() => !document.querySelector('#composer textarea').value);
    await p.waitForFunction(() => document.querySelector('[data-message-id=current] .dck-followups button')?.disabled);
    ok('follow-ups wait for streaming, protect drafts and attachments, follow context review, reject double activation and redraw on regeneration');

    const native = reply.locator('table');
    const labels = () => native.locator('tbody tr td:first-child').allTextContents();
    const price = native.getByRole('button', { name: 'Sort by Price' });
    const name = native.getByRole('button', { name: 'Sort by Label' });
    assert.deepEqual(await labels(), ['Plan 10', 'Plan 2', 'Alpha']);
    await price.click();
    assert.deepEqual(await labels(), ['Plan 2', 'Plan 10', 'Alpha']);
    assert.equal(await price.locator('..').getAttribute('aria-sort'), 'ascending');
    await reply.getByRole('button', { name: 'Copy table' }).click();
    await p.locator('#dck-toast').filter({ hasText: 'Table copied' }).waitFor();
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'Label\tPrice\nPlan 2\t-2\nPlan 10\t10\nAlpha\t1,200');
    const [download] = await Promise.all([p.waitForEvent('download'), reply.getByRole('button', { name: 'Download table as CSV' }).click()]);
    assert.equal(download.suggestedFilename(), 'table.csv');
    assert.equal(fs.readFileSync(await download.path(), 'utf8'), '\ufeffLabel,Price\r\nPlan 2,-2\r\nPlan 10,10\r\nAlpha,"1,200"');
    await price.click();
    assert.deepEqual(await labels(), ['Alpha', 'Plan 10', 'Plan 2']);
    await price.click();
    assert.deepEqual(await labels(), ['Plan 10', 'Plan 2', 'Alpha']);
    await name.focus();
    await p.keyboard.press('Enter');
    assert.deepEqual(await labels(), ['Alpha', 'Plan 2', 'Plan 10']);
    await native.locator('tbody').evaluate((body, html) => { body.innerHTML = html; }, row('Updated', '3') + row('Another', '1'));
    await p.waitForFunction(() => !document.querySelector('th[aria-sort]'));
    await price.click();
    assert.deepEqual(await labels(), ['Another', 'Updated']);
    assert.equal(await reply.locator('.ds-scroll-area + .dck-table-actions').count(), 1);
    assert.equal(await native.locator('.dck-table-sort').count(), 2);
    assert.ok(await reply.locator('.ds-scroll-area').evaluate(el => {
      el.scrollLeft = el.scrollWidth;
      return el.scrollLeft > 0;
    }), 'DeepSeek retains its horizontal scroll container');
    ok('native table supports keyboard sorting, reset, clipboard, CSV and host replacement without duplicating controls');

    const other = await ctx.newPage();
    await other.goto(p.url());
    const historicalChip = other.locator('[data-message-id=used] .dck-followups button');
    await historicalChip.waitFor();
    await p.bringToFront();
    await settingsTab(p, 'Messages');
    await toggle(p, 'Follow-up suggestions');
    await currentChips.first().waitFor({ state: 'detached' });
    await historicalChip.waitFor({ state: 'detached' });
    assert.ok(await reply.locator('#suggestion pre').isVisible(), 'disabled follow-ups leave their source visible');
    await toggle(p, 'Markdown table tools');
    await reply.locator('.dck-table-actions').waitFor({state:'detached'});
    assert.deepEqual(await labels(), ['Updated', 'Another']);
    await toggle(p, 'Markdown table tools');
    await reply.locator('.dck-table-actions').waitFor();
    await other.close();
    await p.reload();
    await p.waitForSelector('#dck-fab');
    await setReply(fence(tag, good), false);
    await settingsTab(p, 'Messages');
    assert.equal(await p.getByRole('checkbox', { name: 'Follow-up suggestions' }).isChecked(), false);
    assert.equal(await p.locator('.dck-followups').count(), 0);
    await toggle(p, 'Follow-up suggestions');
    await close(p);
    await currentChips.first().waitFor();
    assert.ok(await currentChips.first().isEnabled());
    assert.ok(await p.locator('[data-message-id=used] .dck-followups button').isDisabled());
    assert.deepEqual(await labels(), ['Plan 10', 'Plan 2', 'Alpha']);
    assert.deepEqual(p.errs, []);
    ok('follow-up setting persists across reload and existing responses rehydrate from native Markdown');
  } finally { await ctx.close(); }
}

async function visuals() {
  const ctx = await launch(1000, 900);
  const p = await open(ctx, visPage(fence('chart', CHART) + '<p id="gap">between</p>' + fence('viz', WIDGET) + fence('viz', BROKEN)));
  const hosts = new Set();
  p.on('request', (r) => { try { hosts.add(new URL(r.url()).host); } catch (e) { /* ignore */ } });
  await p.waitForSelector('.dck-vis[data-kind=chart] svg.dck-csvg', { timeout: 8000 });
  assert.strictEqual(await p.locator('.dck-vis[data-kind=chart] rect.dck-bar').count(), 3);
  assert.ok(await p.evaluate(() => getComputedStyle(document.querySelector('.md-code-block')).display === 'none'), 'source block hidden');
  assert.strictEqual(await p.locator('.dck-vis[data-kind=chart] .dck-ctitle').innerText(), 'Monthly API usage');
  assert.ok(await p.evaluate(() => document.querySelector('.md-code-block').nextElementSibling.classList.contains('dck-vis')), 'card sits right after its block');
  ok('chart block becomes a card and the source is hidden');

  await p.locator('.dck-vis[data-kind=chart]').hover();
  await p.locator('.dck-vis[data-kind=chart] .dck-vbtn:has-text("Code")').click();
  assert.ok(await p.evaluate(() => getComputedStyle(document.querySelector('.md-code-block')).display !== 'none'), 'Code shows the source');
  await p.locator('.dck-vis[data-kind=chart] .dck-vbtn:has-text("Hide code")').click();
  assert.ok(await p.evaluate(() => getComputedStyle(document.querySelector('.md-code-block')).display === 'none'));
  const [d1] = await Promise.all([p.waitForEvent('download'), p.locator('.dck-vis[data-kind=chart] .dck-vbtn:has-text("SVG")').click()]);
  const svgPath = path.join(os.tmpdir(), 'dck-' + Date.now() + '.svg');
  await d1.saveAs(svgPath);
  const svgText = fs.readFileSync(svgPath, 'utf8'); fs.unlinkSync(svgPath);
  assert.ok(svgText.startsWith('<svg') && !/var\(/.test(svgText), 'svg export has real colours');
  assert.ok(/monthly-api-usage\.svg/.test(d1.suggestedFilename()), d1.suggestedFilename());
  const [d2] = await Promise.all([p.waitForEvent('download'), p.locator('.dck-vis[data-kind=chart] .dck-vbtn:has-text("PNG")').click()]);
  const pngPath = path.join(os.tmpdir(), 'dck-' + Date.now() + '.png');
  await d2.saveAs(pngPath);
  const png = fs.readFileSync(pngPath); fs.unlinkSync(pngPath);
  assert.strictEqual(png.slice(1, 4).toString(), 'PNG', 'png signature');
  ok('Code toggle, SVG and PNG downloads');

  // tooltip
  const box = await p.locator('.dck-vis[data-kind=chart] rect.dck-hit').first().boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.waitForSelector('.dck-tip:visible');
  assert.ok(/Jan/.test(await p.locator('.dck-tip').innerText()) && /12/.test(await p.locator('.dck-tip').innerText()));
  ok('hover tooltip');

  // widget
  const frameEl = p.locator('.dck-vis[data-kind=viz] iframe').first();
  await frameEl.waitFor();
  assert.strictEqual(await frameEl.getAttribute('sandbox'), 'allow-scripts', 'sandbox is scripts only');
  assert.strictEqual(await frameEl.getAttribute('referrerpolicy'), 'no-referrer', 'widget does not send the chat URL as a referrer');
  const fl = p.frameLocator('.dck-vis[data-kind=viz] iframe').first();
  await fl.locator('#inc').click(); await fl.locator('#inc').click();
  assert.strictEqual(await fl.locator('#n').innerText(), '2', 'widget script runs');
  await p.waitForFunction(() => document.querySelector('.dck-vis[data-kind=viz] iframe').clientHeight > 250);
  ok('widget runs in the sandbox and sizes itself to its content');

  const resizer = p.locator('.dck-visresize').first();
  await resizer.scrollIntoViewIfNeeded();
  const before = await resizer.boundingBox();
  await p.mouse.move(before.x + before.width - 3, before.y + before.height - 3);
  await p.mouse.down();
  await p.mouse.move(before.x + before.width - 3, before.y + before.height - 73, { steps: 8 });
  await p.mouse.up();
  assert.ok((await resizer.boundingBox()).height < before.height - 50, 'dragging the resize handle changes widget height');
  assert.equal(await fl.locator('#n').innerText(), '2', 'resizing preserves widget state');

  const [widgetDownload] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download widget HTML' }).first().click()]);
  assert.equal(widgetDownload.suggestedFilename(), 'deepseek-widget.html');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dck-widget-'));
  const file = path.join(dir, widgetDownload.suggestedFilename());
  const offline = await ctx.newPage();
  try {
    await widgetDownload.saveAs(file);
    await offline.goto(pathToFileURL(file).href);
    assert.equal(await offline.locator('iframe').getAttribute('sandbox'), 'allow-scripts');
    assert.equal(await offline.locator('iframe').getAttribute('referrerpolicy'), 'no-referrer');
    const view = offline.frameLocator('iframe');
    await view.locator('#inc').click();
    assert.equal(await view.locator('#n').innerText(), '1');
    assert.equal(await view.locator('.v-card').evaluate(el => getComputedStyle(el).borderRadius), '12px');
    const outside = offline.frames().find(f => f.parentFrame() === offline.mainFrame());
    assert.equal(await outside.evaluate(() => {
      try { return parent.document.title; } catch (_) { return 'isolated'; }
    }), 'isolated');
    assert.equal(await outside.evaluate(() => fetch('https://example.com/').then(() => 'reached', () => 'blocked')), 'blocked');
  } finally { await offline.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  ok('widget resizes in place and its downloaded HTML works offline with Kit styles and iframe isolation');

  // The expanded view must preserve the exact same isolation settings.
  await p.locator('.dck-vis[data-kind=viz]').first().locator('.dck-vbtn:has-text("Full size")').click();
  const fullFrame = p.locator('.dck-visfull iframe');
  assert.strictEqual(await fullFrame.getAttribute('sandbox'), 'allow-scripts');
  assert.strictEqual(await fullFrame.getAttribute('referrerpolicy'), 'no-referrer');
  await p.locator('.dck-visfull button[aria-label="Close"]').click();
  ok('full-size widget keeps the same sandbox and referrer policy');

  const frame = p.frames().find((f) => f !== p.mainFrame() && f.parentFrame() === p.mainFrame());
  assert.ok(frame, 'widget frame exists');
  const blocked = await frame.evaluate(() => fetch('https://example.com/x').then(() => 'reached', () => 'blocked'));
  assert.strictEqual(blocked, 'blocked', 'widget fetch is blocked by its CSP');
  const guard = await frame.evaluate(() => {
    let popup;
    try { popup = window.open('https://example.com/'); } catch (e) { popup = null; }
    let parentAccess = 'allowed';
    try { void parent.document.title; } catch (e) { parentAccess = 'denied'; }
    return { popupBlocked: popup === null, parentAccess: parentAccess };
  });
  assert.deepStrictEqual(guard, { popupBlocked: true, parentAccess: 'denied' }, 'widget cannot open a popup or reach the host page');
  await frame.evaluate(() => {
    const a = document.createElement('a');
    a.href = 'https://example.com/';
    a.target = '_top';
    document.body.appendChild(a);
    a.click();
  });
  await p.waitForTimeout(100);
  assert.strictEqual(p.url(), 'https://chat.deepseek.com/a/chat/s/1', 'widget cannot navigate the top-level page');
  const selfNavigation = frame.waitForURL('about:blank');
  await fl.locator('#self').click();
  await selfNavigation;
  assert.strictEqual(frame.url(), 'about:blank', 'widget can navigate its own iframe');
  assert.strictEqual(p.url(), 'https://chat.deepseek.com/a/chat/s/1', 'self-navigation leaves the chat page untouched');
  assert.ok([...hosts].every((h) => h === 'chat.deepseek.com' || h === ''), 'no external resource request was observed during normal rendering: ' + [...hosts].join(','));
  ok('widget blocks fetch, popups and top-level navigation while remaining isolated from the page');

  // error path
  const bad = p.locator('.dck-vis[data-kind=viz]').nth(1);
  await bad.locator('.dck-viserr-text').waitFor({ timeout: 5000 });
  assert.ok(/boom/.test(await bad.locator('.dck-viserr-text').innerText()));
  await bad.locator('.dck-vbtn:has-text("Send error to DeepSeek")').click();
  const sent = await p.locator('textarea').inputValue();
  assert.ok(/boom/.test(sent) && /```viz/.test(sent), sent);
  ok('a widget error can be sent to the message box (not auto-sent)');

  const stray = p.errs.filter((m) => !/boom/.test(m)); // the broken widget throws on purpose
  assert.strictEqual(stray.length, 0, stray.join(';'));
  // diagnostics + prompt row
  await settingsTab(p, 'Diagnostics');
  const brief = await p.locator('#dck-drawer').innerText();
  assert.ok(/Everything found/.test(brief) && !/Widget sandbox/.test(brief), 'with no problems the OK rows stay folded');
  await allChecks(p);
  const diag = await p.locator('#dck-drawer').innerText();
  assert.ok(/Widget sandbox/.test(diag) && /isolated frames run scripts/.test(diag), diag);
  assert.ok(/3 chart\/viz block\(s\)/.test(diag), diag);
  await close(p);
  await p.click('#dck-fab');
  await p.click('[role=tab]:has-text("Prompts")');
  assert.ok(/Visuals/.test(await p.locator('#dck-drawer').innerText()), 'Visuals prompt listed');
  ok('Diagnostics and the Visuals prompt row');

  // turning it off
  await close(p);
  await settingsTab(p, 'Visuals');
  const visualsRow = p.locator('.dck-setrow:has-text("Draw charts and widgets")');
  assert.ok(!/isolated iframe/.test(await visualsRow.innerText()), 'help is collapsed until asked for');
  await visualsRow.locator('.dck-infobtn').click();
  const visualsCopy = await visualsRow.innerText();
  assert.ok(/isolated iframe/.test(visualsCopy) && /can navigate that frame/.test(visualsCopy) && /untrusted/.test(visualsCopy), 'Visuals info explains the sandbox and self-navigation limitation');
  assert.strictEqual(await visualsRow.locator('.dck-switch input').isChecked(), true, 'opening the info panel does not toggle the setting');
  await visualsRow.locator('.dck-infobtn').click();
  assert.ok(!/isolated iframe/.test(await visualsRow.innerText()), 'second click closes it');
  await toggle(p, 'Draw charts and widgets');
  await p.waitForTimeout(300);
  assert.strictEqual(await p.locator('.dck-vis').count(), 0, 'cards removed');
  assert.ok(await p.evaluate(() => getComputedStyle(document.querySelector('.md-code-block')).display !== 'none'), 'plain block is back');
  await toggle(p, 'Draw charts and widgets');
  await p.waitForSelector('.dck-vis[data-kind=chart] svg', { timeout: 5000 });
  ok('the switch removes and restores cards');
  await ctx.close();

  // streaming placeholder, then the finished card
  const ctx2 = await launch(1000, 700);
  const p2 = await open(ctx2, visPage(fence('chart', CHART, true)));
  await p2.waitForSelector('.dck-visph');
  assert.ok(/Building chart/.test(await p2.locator('.dck-vis').innerText()));
  assert.strictEqual(await p2.locator('svg.dck-csvg').count(), 0, 'nothing drawn while streaming');
  await p2.evaluate(() => { const b = document.querySelector('.acts > div[aria-disabled]:not([data-dck-act])'); b.removeAttribute('aria-disabled'); b.style.cssText = ''; });
  await p2.waitForSelector('svg.dck-csvg', { timeout: 5000 });
  ok('placeholder while the site is still writing, card when it finishes');
  await ctx2.close();

  // bad chart json
  const ctx3 = await launch(1000, 700);
  const p3 = await open(ctx3, visPage(fence('chart', '{ "type": "bar", ')));
  await p3.waitForSelector('.dck-viserr-text', { timeout: 5000 });
  assert.ok(/not valid JSON/.test(await p3.locator('.dck-viserr-text').innerText()));
  await ctx3.close();
  ok('a broken chart shows a readable error');

  // light page
  const ctx4 = await launch(1000, 700);
  const p4 = await open(ctx4, visPage(fence('chart', CHART), '#ffffff').replace('color:#eee', 'color:#111'));
  await p4.waitForSelector('.dck-vis svg.dck-csvg', { timeout: 5000 });
  assert.strictEqual(await p4.locator('.dck-vis').getAttribute('data-theme'), 'light');
  ok('light pages get the light card');
  await ctx4.close();
}

// ---------- Hidden mode must not touch the site's hidden measuring copy of a box (its height comes from that text)
async function mirror() {
  const ctxText = '[DeepSeek Kit]\nInstructions (Default):\nline\n[End of Instructions]\n\nhello';
  const html = `<body style="background:#151517;color:#eee;margin:0"><div id="bubble" data-message-author-role="user">${ctxText.replace(/\n/g, '<br>')}</div><div id="assistant" data-message-author-role="assistant"></div><div id="unrelated"></div><div id="wrap"><textarea id="ta"></textarea><div class="ds-textarea__mirror" id="mir"></div></div><div id="wrap2"><textarea id="ta2"></textarea><div class="b13855df" id="mir2"></div></div></body>`;
  const ctx = await launch(1000, 800);
  const p = await open(ctx, html);
  await p.click('#dck-fab');
  await p.locator('#dck-drawer button:has-text("Hidden")').first().click();
  await p.waitForTimeout(500);
  await p.evaluate((t) => { document.getElementById('mir').textContent = t; document.getElementById('mir2').textContent = t; document.getElementById('bubble').textContent = t; document.getElementById('assistant').textContent = t; document.getElementById('unrelated').textContent = t; }, ctxText);
  await p.waitForTimeout(600);
  assert.strictEqual(await p.evaluate(() => document.getElementById('mir').textContent.indexOf('[DeepSeek Kit]') === 0), true, 'the measuring copy keeps its full text');
  assert.strictEqual(await p.evaluate(() => document.getElementById('mir2').textContent.indexOf('[DeepSeek Kit]') === 0), true, 'the message box copy (any class name) keeps its full text');
  assert.strictEqual(await p.evaluate(() => document.getElementById('bubble').textContent.indexOf('[DeepSeek Kit]') === -1), true, 'the chat bubble is still shortened');
  assert.strictEqual(await p.locator('#assistant').textContent(), ctxText, 'assistant text is not stripped');
  assert.strictEqual(await p.locator('#unrelated').textContent(), ctxText, 'non-message text is not stripped');
  // The drawer is already open; the floating button is hidden while it is open.
  await p.locator('label.dck-onlabel').click();
  assert.strictEqual(await p.locator('input[aria-label="Enable DeepSeek Kit"]').isChecked(), false);
  await p.evaluate(t => { document.getElementById('bubble').textContent = t; }, ctxText);
  await p.waitForTimeout(400);
  assert.strictEqual(await p.locator('#bubble').textContent(), ctxText, 'disabled Kit leaves user message intact');
  ok('Hidden mode: bubbles are shortened, the site measuring copy of a box is left alone');
  await ctx.close();
}

// ---------- Markdown preview
async function mdPreview() {
  const MDTEXT = '# Project Notes\n\nThis is **important**.\n\n- First item\n- Second item\n\n---\n\n1. First step\n2. Second step\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nlet x = 1;\n```';
  const HOSTILE = '<script>window.__pwn=1</script>\n\n<img src="https://evil.example/a.png" onerror="window.__pwn=2">\n\n[click](javascript:window.__pwn=3)\n\n![pixel](https://evil.example/p.png)\n\n[ok](https://example.com/page)';
  const ctx = await launch(1000, 900);
  const reqs = new Set();
  const p = await open(ctx, visPage(fence('markdown', MDTEXT) + '<p id="gap">between</p>' + fence('js', 'a = 1') + fence('md', HOSTILE) + fence('markdown', '# Streaming', true)));
  p.on('request', (r) => { try { reqs.add(new URL(r.url()).host); } catch (e) { /* ignore */ } });
  await p.waitForSelector('[data-dck-act]');
  const blocks = () => p.locator('.md-code-block');
  const hasBtn = (i, label) => blocks().nth(i).locator('[data-dck-act="preview"]:has-text("' + label + '")').count();
  assert.strictEqual(await hasBtn(0, 'Preview'), 1, 'a markdown block offers Preview');
  assert.strictEqual(await blocks().nth(1).locator('[data-dck-act="preview"]').count(), 0, 'a js block does not');
  assert.strictEqual(await hasBtn(2, 'Preview'), 1, 'md is the same as markdown');
  assert.strictEqual(await blocks().nth(3).locator('[data-dck-act="preview"]').count(), 0, 'no Preview while the block is still being written');
  ok('Preview is offered on finished markdown blocks only');

  const sourceBefore = await p.evaluate(() => document.querySelectorAll('.md-code-block pre')[0].textContent);
  await blocks().nth(0).locator('[data-dck-act="preview"]').click();
  await p.waitForSelector('.md-code-block .dck-mdprev h1');
  const v = await p.evaluate(() => {
    const box = document.querySelector('.md-code-block');
    const prev = box.querySelector(':scope > .dck-mdprev');
    const src = box.querySelector(':scope > pre');
    return {
      h1: prev.querySelector('h1').textContent, strong: prev.querySelector('strong').textContent,
      ul: prev.querySelectorAll('ul li').length, ol: prev.querySelectorAll('ol li').length, hr: prev.querySelectorAll('hr').length,
      td: prev.querySelectorAll('td').length, code: prev.querySelector('pre code').textContent,
      srcHidden: getComputedStyle(src).display === 'none', prevShown: getComputedStyle(prev).display !== 'none',
      innerHeaderButtons: prev.querySelectorAll('[data-dck-act]').length, innerNumbered: prev.querySelectorAll('pre[data-dck-lines]').length,
      headerStill: !!box.querySelector('.md-code-block-banner-wrap'),
    };
  });
  assert.deepStrictEqual(v, { h1: 'Project Notes', strong: 'important', ul: 2, ol: 2, hr: 1, td: 2, code: 'let x = 1;', srcHidden: true, prevShown: true, innerHeaderButtons: 0, innerNumbered: 0, headerStill: true });
  assert.strictEqual(await hasBtn(0, 'Source'), 1, 'the button now says Source');
  assert.strictEqual(await blocks().nth(0).locator('[data-dck-act="collapse"]').count(), 0, 'no Collapse while previewing');
  ok('Preview draws the rendered markdown and hides the source (header and its code blocks left alone)');
  // the site can restyle table cells inside its code block; the text must still clear the borders
  await p.addStyleTag({ content: '.md-code-block th, .md-code-block td, .md-code-block table td { padding: 0 !important; }' });
  const pad = await p.evaluate(() => { const c = getComputedStyle(document.querySelector('.md-code-block .dck-mdprev td')); return [c.paddingLeft, c.paddingTop]; });
  assert.ok(parseFloat(pad[0]) >= 12 && parseFloat(pad[1]) >= 6, 'table cell padding survives a site rule: ' + pad);
  ok('Preview table cells keep their padding even if the site resets it');

  await blocks().nth(0).locator('[data-dck-act="preview"]').click();
  await p.waitForTimeout(200);
  const back = await p.evaluate(() => ({ prev: document.querySelectorAll('.dck-mdprev').length, shown: getComputedStyle(document.querySelector('.md-code-block pre')).display !== 'none', text: document.querySelectorAll('.md-code-block pre')[0].textContent, flag: document.querySelector('.md-code-block').hasAttribute('data-dck-prev') }));
  assert.deepStrictEqual({ prev: back.prev, shown: back.shown, flag: back.flag }, { prev: 0, shown: true, flag: false });
  assert.strictEqual(back.text, sourceBefore, 'the original source text is never changed');
  assert.strictEqual(await hasBtn(0, 'Preview'), 1);
  ok('Source switches back; the original text is untouched');

  // hostile markdown
  await blocks().nth(2).locator('[data-dck-act="preview"]').click();
  await p.waitForSelector('.md-code-block:nth-of-type(3) .dck-mdprev, .dck-mdprev');
  await p.waitForTimeout(300);
  const h = await p.evaluate(() => {
    const prev = Array.from(document.querySelectorAll('.dck-mdprev')).pop();
    return { active: prev.querySelectorAll('script, img, iframe, svg, object, embed').length, handlers: Array.from(prev.querySelectorAll('*')).filter((e) => Array.from(e.attributes).some((a) => /^on/i.test(a.name))).length,
      hrefs: Array.from(prev.querySelectorAll('a')).map((a) => a.getAttribute('href')), text: prev.textContent, pwn: window.__pwn || 0 };
  });
  assert.deepStrictEqual({ active: h.active, handlers: h.handlers, hrefs: h.hrefs, pwn: h.pwn }, { active: 0, handlers: 0, hrefs: ['https://example.com/page'], pwn: 0 });
  assert.ok(h.text.indexOf('<script>') >= 0 && h.text.indexOf('[image: pixel]') >= 0, 'markup shown as text, image shown as a label');
  assert.ok(!reqs.has('evil.example'), 'no request was made for the image or anything else in the source');
  ok('hostile markdown: nothing runs, no image is fetched, only the safe link remains');

  // streaming: no Preview while writing, appears when finished; an open preview follows the text
  await p.evaluate(() => document.querySelectorAll('.md-code-block')[3].querySelectorAll('div[role=button]:not([data-dck-act])').forEach((n) => { n.removeAttribute('aria-disabled'); n.style.cssText = ''; }));
  await p.waitForSelector('.md-code-block:nth-of-type(4) [data-dck-act="preview"], [data-dck-act="preview"]');
  await p.waitForTimeout(400);
  assert.strictEqual(await hasBtn(3, 'Preview'), 1, 'Preview appears once the site finishes the block');
  await blocks().nth(3).locator('[data-dck-act="preview"]').click();
  await p.evaluate(() => { const pre = document.querySelectorAll('.md-code-block')[3].querySelector('pre'); pre.insertAdjacentHTML('beforeend', '\n<span>more text</span>'); });
  await p.waitForTimeout(500);
  assert.ok(await p.evaluate(() => document.querySelectorAll('.dck-mdprev')[document.querySelectorAll('.dck-mdprev').length - 1].textContent.indexOf('more text') >= 0), 'an open preview redraws when the block text changes');
  ok('streaming: Preview waits for the finished block; an open preview follows edits');

  // the setting
  await settingsTab(p, 'Code blocks');
  await toggle(p, 'Markdown preview');
  await p.waitForTimeout(400);
  await close(p);
  assert.strictEqual(await p.locator('[data-dck-act="preview"]').count(), 0, 'switching it off removes the buttons');
  assert.strictEqual(await p.locator('.dck-mdprev').count(), 0, 'and closes open previews');
  assert.ok(await p.evaluate(() => Array.from(document.querySelectorAll('.md-code-block pre')).every((x) => getComputedStyle(x).display !== 'none')), 'every source is visible again');
  ok('the Markdown preview setting');
  assert.deepStrictEqual(p.errs.filter((m) => !/boom/.test(m)), [], 'no page errors');
  await ctx.close();
}

// ---------- Question forms (```ask blocks)
async function askForms() {
  const SPEC = JSON.stringify({ questions: [
    { question: 'What kind of application?', options: ['Web application', 'Desktop application'] },
    { question: 'Which features?', type: 'multi', options: [{ label: 'Login', description: 'email and password' }, 'Dashboard'] },
    { question: 'Anything else?', type: 'text' },
  ] });
  const page = (mode) => `<body style="background:#151517;color:#eee;margin:0"><div style="width:700px;padding:20px">${fence('ask', SPEC)}<p id="gap">between</p>${fence('ask', '{ this is not json')}</div><div id="box" style="border-radius:20px;background:#2b2b2e;padding:16px;width:700px;margin:20px"><textarea id="main" style="width:100%"></textarea><div role="button" aria-label="Send" id="sendbtn" style="width:30px;height:30px"><svg width="12" height="12"><rect width="12" height="12"/></svg></div></div><script>window.__sent=[];window.__enter=0;window.__clicks=0;var m=document.getElementById("main");m.addEventListener("keydown",function(e){if(e.key==="Enter"&&!e.shiftKey){window.__enter++;if("${mode}"==="enter"){window.__sent.push(m.value);m.value="";}else if("${mode}"==="slow-enter"){e.preventDefault();window.__sent.push(m.value);setTimeout(function(){m.value="";},1800);}}});document.getElementById("sendbtn").addEventListener("click",function(){window.__clicks++;if("${mode}"==="dead")return;window.__sent.push(m.value);m.value="";});</script></body>`;
  const ctx = await launch(1000, 1100);
  const p = await open(ctx, page('enter'));
  const hosts = new Set();
  p.on('request', (r) => { try { hosts.add(new URL(r.url()).host); } catch (e) { /* ignore */ } });
  const card = p.locator('.dck-vis[data-kind=ask]').first();
  await card.waitFor({ timeout: 8000 });
  await p.waitForSelector('.dck-ask .dck-ask-opt');
  // "Send answers straight away" is on by default now; these first checks cover the "Add to message" mode
  await settingsTab(p, 'Messages');
  await toggle(p, 'Send answers straight away');
  await close(p);
  await p.waitForFunction(() => document.querySelector('.dck-ask-submit').textContent === 'Add to message');
  const info = await p.evaluate(() => ({
    fs: document.querySelectorAll('.dck-vis[data-kind=ask]')[0].querySelectorAll('fieldset').length,
    radios: document.querySelectorAll('.dck-vis[data-kind=ask]')[0].querySelectorAll('input[type=radio]').length,
    boxes: document.querySelectorAll('.dck-vis[data-kind=ask]')[0].querySelectorAll('input[type=checkbox]').length,
    hidden: getComputedStyle(document.querySelector('.md-code-block')).display === 'none',
    label: document.querySelector('.dck-vislabel').textContent, desc: document.querySelector('.dck-ask-optdesc')?.textContent ?? null,
    disabled: document.querySelector('.dck-ask-submit').disabled, submit: document.querySelector('.dck-ask-submit').textContent,
  }));
  assert.deepStrictEqual(info, { fs: 1, radios: 3, boxes: 0, hidden: true, label: 'Questions', desc: null, disabled: true, submit: 'Add to message' });
  ok('an ask block becomes a form card (source hidden, Add disabled until you answer)');

  // add to message
  const first = p.locator('.dck-vis[data-kind=ask]').first();
  const step = (name) => first.locator(name === 'Next' ? '[aria-label="Next question"]' : '[aria-label="Previous question"]').click();
  assert.strictEqual(await first.locator('.dck-ask-progress').innerText(), '1 of 3');
  assert.strictEqual(await first.locator('.dck-ask-submit').isVisible(), false, 'Add to message waits for the last question');
  await first.locator('.dck-ask-opt', { hasText: 'Web application' }).click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-progress').textContent === '2 of 3');
  assert.strictEqual(await first.locator('fieldset').count(), 1);
  assert.strictEqual(await first.locator('input[type=radio]').count(), 0);
  assert.strictEqual(await first.locator('input[type=checkbox]').count(), 3);
  assert.strictEqual(await first.locator('.dck-ask-optdesc').innerText(), 'email and password');
  await first.locator('.dck-ask-opt', { hasText: 'Login' }).click();
  await step('Next');
  assert.strictEqual(await first.locator('.dck-ask-progress').innerText(), '3 of 3');
  await first.locator('.dck-ask-text').fill('keep it simple');
  await p.fill('#main', 'hello');
  await first.locator('.dck-ask-submit').click();
  const want = 'Here are my answers to your questions.\n\nQ1: What kind of application?\nA1: Web application\n\nQ2: Which features?\nA2: Login\n\nQ3: Anything else?\nA3: keep it simple';
  assert.strictEqual(await p.inputValue('#main'), 'hello\n\n' + want, 'answers go after what you had typed');
  assert.ok((await first.locator('.dck-ask-note').innerText()).indexOf('press Enter') >= 0);
  await step('Back');
  await first.locator('.dck-ask-opt', { hasText: 'Dashboard' }).click();
  await step('Next');
  await first.locator('.dck-ask-submit').click();
  const v2 = await p.inputValue('#main');
  assert.ok(v2.startsWith('hello\n\n') && v2.indexOf('Login, Dashboard') > 0 && v2.split('Here are my answers to your questions.').length === 2, 'answering again replaces the earlier answers: ' + JSON.stringify(v2));
  assert.strictEqual(await p.evaluate(() => window.__sent.length), 0, 'nothing is sent in this mode');
  ok('Add to message: appended after your text, and re-adding replaces instead of duplicating');

  // typing in the form never triggers the Kit or the site
  const enters = await p.evaluate(() => window.__enter);
  await first.locator('.dck-ask-text').press('Enter');
  await first.locator('.dck-ask-text').press('Enter');
  assert.strictEqual(await p.inputValue('#main'), v2, 'Enter inside the form does not touch the message box');
  assert.strictEqual(await p.evaluate(() => window.__enter), enters, 'and the site never sees it as a send');
  ok('typing inside the form never inserts context or sends');

  // A deleted draft is not sent. Re-add, then edit the form without re-adding.
  await p.fill('#main', '');
  await p.waitForTimeout(800);
  assert.ok(await first.locator('textarea').isEnabled(), 'deleting an unsent draft does not lock the card');
  await first.locator('.dck-ask-submit').click();
  const submitted = await p.inputValue('#main');
  const submittedAnswer = await first.locator('.dck-ask-text').inputValue();
  assert.ok(submittedAnswer.trim(), 'the snapshot contains a nonempty free-text answer');
  assert.ok(submitted.includes('A3: ' + submittedAnswer.trim()), 'compiled answers trim surrounding whitespace');
  await first.locator('.dck-ask-text').fill('edited but not submitted');
  await p.evaluate(html => { document.getElementById('gap').insertAdjacentHTML('afterend', html); }, fence('ask', SPEC));
  const twin = p.locator('.dck-vis[data-kind=ask]').nth(1);
  await twin.locator('input[type=radio]').first().waitFor();
  await p.locator('#main').press('Enter');
  await p.waitForFunction(() => /Answers sent/.test(document.querySelector('.dck-ask-note').textContent), null, { timeout: 4000 });
  assert.ok(await first.locator('textarea').isDisabled(), 'sent: the active text field is locked');
  assert.strictEqual(await first.locator('textarea').inputValue(), submittedAnswer, 'locked answers match the original untrimmed snapshot');
  const actualSent = await p.evaluate(() => window.__sent.slice());
  assert.strictEqual(actualSent.length, 1, 'the manual message was actually sent once');
  assert.ok(actualSent[0].includes(submitted), 'the actual sent message contains the submitted answers');
  assert.ok(!actualSent[0].includes('edited but not submitted'), 'later form edits were not sent');
  assert.notStrictEqual(await first.locator('textarea').inputValue(), 'edited but not submitted');
  assert.ok(await twin.locator('input[type=radio]').first().isEnabled(), 'identical second form remains independent');
  await p.evaluate(() => { document.getElementById('gap').nextElementSibling.remove(); });
  await p.waitForFunction(() => document.querySelectorAll('.dck-vis[data-kind=ask]').length === 2);
  await step('Back'); await step('Back');
  assert.ok(await first.locator('input[type=radio]').first().isDisabled(), 'sent: the options are locked');
  assert.ok(await first.locator('.dck-ask-again').isVisible());
  await p.evaluate((html) => { const b = document.querySelector('.md-code-block'); b.insertAdjacentHTML('afterend', html); b.remove(); }, fence('ask', SPEC));
  await p.waitForFunction(() => { const c = document.querySelector('.dck-vis[data-kind=ask]'); return c && /Answers sent/.test(c.querySelector('.dck-ask-note').textContent); }, null, { timeout: 4000 });
  const re = p.locator('.dck-vis[data-kind=ask]').first();
  assert.ok(await re.locator('input[type=radio]').first().isDisabled(), 'a redrawn card comes back locked');
  assert.ok(await re.locator('.dck-ask-opt', { hasText: 'Web application' }).locator('input').isChecked(), 'and still shows what was sent');
  await re.locator('.dck-ask-again').click();
  assert.ok(await re.locator('input[type=radio]').first().isEnabled(), 'Answer again unlocks it');
  ok('after the answers are sent the card is read-only (even redrawn); Answer again unlocks it');

  // the broken block
  const bad = p.locator('.dck-vis[data-kind=ask]').nth(1);
  assert.ok((await bad.innerText()).indexOf('could not be shown') >= 0, 'invalid JSON says so');
  assert.ok((await bad.innerText()).indexOf('question form hit a problem') >= 0, 'in the right words');
  assert.strictEqual(await bad.locator('.dck-visactions .dck-vbtn:has-text("Code")').count(), 1, 'and offers the source');
  ok('an invalid block shows a clear message with the source one click away');

  // send straight away - context due (first message, Insert on Enter is on): the Kit adds it first, you review
  await p.click('#dck-fab'); // the Messages section is still open from the first visit
  await p.locator('#dck-drawer button:has-text("Visible")').first().click(); // Hidden is the default; this part checks the review flow
  await p.click('[role=tab]:has-text("Settings")');
  await toggle(p, 'Send answers straight away');
  await close(p);
  assert.strictEqual(await first.locator('.dck-ask-submit').innerText(), 'Send answers', 'the button says what it will do');
  await p.goto('https://chat.deepseek.com/'); // a new chat: the first message is due the built-in prompts
  await p.waitForSelector('.dck-ask .dck-ask-opt');
  const nf = p.locator('.dck-vis[data-kind=ask]').first();
  await nf.locator('.dck-ask-opt', { hasText: 'Web application' }).click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-progress').textContent === '2 of 3');
  await nf.locator('[aria-label="Next question"]').click();
  await nf.locator('.dck-ask-submit').click();
  await p.waitForFunction(() => /Context added|Answers sent|Could not/.test(document.querySelector('.dck-ask-note').textContent), null, { timeout: 6000 });
  const rev = await p.evaluate(() => ({ note: document.querySelector('.dck-ask-note').textContent, box: document.getElementById('main').value, sent: window.__sent.length }));
  assert.ok(/review it/.test(rev.note) && rev.box.indexOf('[DeepSeek Kit]') >= 0 && rev.box.indexOf('Here are my answers') > 0 && rev.sent === 0, 'due context is added for review, not sent: ' + JSON.stringify(rev).slice(0, 300));
  ok('Send straight away: when context is due the Kit adds it and waits for you');

  // Actual live Send markup: same classes as Stop, but a distinct SVG path.
  await nf.locator('.dck-ask-text').fill('edited after context review');
  await p.evaluate(html => {
    const old = document.getElementById('sendbtn');
    old.outerHTML = html;
    const send = document.querySelector('#box .ds-button');
    send.addEventListener('click', () => {
      window.__clicks++;
      const m = document.getElementById('main');
      window.__sent.push(m.value); m.value = '';
    });
  }, "<div style=\"width: fit-content;\"><div role=\"button\" class=\"ds-button ds-button--primary ds-button--filled ds-button--circle ds-button--m ds-button--icon-relative-m _52c986b\" style=\"--dsl-button-height: 34px;\" tabindex=\"0\"><div class=\"ds-button__background\"></div><div class=\"ds-button__icon ds-button__icon--last-child\"><svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M8.3125 0.980206C8.66767 1.05312 8.97902 1.2042 9.2627 1.43235C9.48724 1.613 9.73029 1.85795 9.97949 2.10716L14.707 6.8347L13.293 8.24876L9 3.95579V15.0417H7V3.95579L2.70703 8.24876L1.29297 6.8347L6.02051 2.10716C6.26971 1.85795 6.51277 1.613 6.7373 1.43235C6.97662 1.23988 7.28445 1.04404 7.6875 0.980206C7.8973 0.947029 8.1031 0.955183 8.3125 0.980206Z\" fill=\"currentColor\"></path></svg></div></div></div>");
  await p.locator('#box .ds-button svg path').click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-note').textContent === 'Answers sent', null, { timeout: 5000 });
  assert.strictEqual(await nf.locator('.dck-ask-text').inputValue(), '', 'mouse send restores the submitted answer, not later edits');
  assert.ok(await nf.locator('.dck-ask-text').isDisabled(), 'unlabelled mouse send locks the form');
  assert.strictEqual(await p.evaluate(() => window.__sent.length), 1, 'the click sent exactly once');
  assert.ok(!(await p.evaluate(() => window.__sent[0])).includes('edited after context review'));
  ok('actual DeepSeek Send icon confirms the original submitted snapshot');
  await settingsTab(p, 'Diagnostics');
  await allChecks(p);
  const report = await p.locator('#dck-drawer').innerText();
  assert.ok(report.includes('recognized (Send icon)'), report);
  assert.ok(report.includes('0 pending submission(s)'), report);
  await p.locator('.dck-diagtoggle').nth(1).click();
  const events = await p.locator('#dck-drawer').innerText();
  assert.ok(events.includes('Send intent: mouse/button') && events.includes('Question submissions confirmed: 1'), events);
  assert.ok(!events.includes('edited after context review'), 'diagnostics must not contain answer text');
  await close(p);

  // ... and with nothing due it goes out on Enter
  await p.goto('https://chat.deepseek.com/a/chat/s/1'); // an existing chat: nothing is due, so Enter just sends
  await p.waitForSelector('.dck-ask .dck-ask-opt');
  const f2 = p.locator('.dck-vis[data-kind=ask]').first();
  await f2.locator('.dck-ask-opt', { hasText: 'Desktop application' }).click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-progress').textContent === '2 of 3');
  await f2.locator('[aria-label="Next question"]').click();
  await f2.locator('.dck-ask-submit').click();
  await p.waitForFunction(() => window.__sent.length === 1, null, { timeout: 6000 });
  assert.strictEqual(await p.inputValue('#main'), '', 'the box emptied');
  assert.ok((await p.evaluate(() => window.__sent[0])).indexOf('Desktop application') > 0);
  await p.waitForFunction(() => document.querySelector('.dck-ask-note').textContent === 'Answers sent');
  assert.ok(await f2.locator('textarea').isDisabled(), 'the answered form is locked');
  await f2.locator('[aria-label="Previous question"]').click();
  await f2.locator('[aria-label="Previous question"]').click();
  assert.ok(await f2.locator('input[type=radio]').first().isDisabled(), 'earlier answers are locked too');
  ok('Send straight away: sent with Enter, the form shows Answers sent and locks');

  // ... and when the site ignores the Enter, the send button is used once
  await ctx.unroute('https://chat.deepseek.com/**');
  await ctx.route('https://chat.deepseek.com/**', (r) => r.fulfill({ contentType: 'text/html', body: page('ignore') }));
  await p.reload();
  await p.waitForSelector('.dck-ask .dck-ask-opt');
  const f3 = p.locator('.dck-vis[data-kind=ask]').first();
  await f3.locator('.dck-ask-opt', { hasText: 'Web application' }).click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-progress').textContent === '2 of 3');
  await f3.locator('[aria-label="Next question"]').click();
  await f3.locator('.dck-ask-submit').click();
  await p.waitForFunction(() => window.__sent.length === 1, null, { timeout: 8000 });
  assert.strictEqual(await p.evaluate(() => window.__sent.length), 1, 'sent exactly once');
  await p.waitForTimeout(2500);
  assert.strictEqual(await p.evaluate(() => window.__sent.length), 1, 'and never a second time');
  ok('Send straight away: falls back to the send button once when Enter is ignored');

  // Enter accepted by the site, but the composer is cleared after the old 1.5 s fallback window.
  await ctx.unroute('https://chat.deepseek.com/**');
  await ctx.route('https://chat.deepseek.com/**', (r) => r.fulfill({ contentType: 'text/html', body: page('slow-enter') }));
  await p.reload();
  await p.waitForSelector('.dck-ask .dck-ask-opt');
  const f4 = p.locator('.dck-vis[data-kind=ask]').first();
  await f4.locator('.dck-ask-opt', { hasText: 'Desktop application' }).click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-progress').textContent === '2 of 3');
  await f4.locator('[aria-label="Next question"]').click();
  await f4.locator('.dck-ask-submit').click();
  await p.waitForFunction(() => window.__sent.length === 1, null, { timeout: 6000 });
  await p.waitForFunction(() => document.getElementById('main').value === '', null, { timeout: 6000 });
  await p.waitForTimeout(300);
  assert.strictEqual(await p.evaluate(() => window.__sent.length), 1, 'the accepted Enter was sent exactly once');
  assert.strictEqual(await p.evaluate(() => window.__clicks), 0, 'no fallback click after Enter was accepted, even with a 1.8 s composer delay');
  await p.waitForFunction(() => document.querySelector('.dck-ask-note').textContent === 'Answers sent');
  ok('Send straight away: a handled Enter is never followed by a delayed fallback click');

  // Hidden mode with context due and a composer that clears 1.8 s after the Enter: the form must not mistake the
  // context sitting in the box for "review it" - it is the Kit's own send in progress.
  await p.click('#dck-fab');
  await p.locator('#dck-drawer button:has-text("Hidden")').first().click();
  await close(p);
  await p.goto('https://chat.deepseek.com/'); // new chat: the first-message context is due
  await p.waitForSelector('.dck-ask .dck-ask-opt');
  const f5 = p.locator('.dck-vis[data-kind=ask]').first();
  await f5.locator('.dck-ask-opt', { hasText: 'Web application' }).click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-progress').textContent === '2 of 3');
  await f5.locator('[aria-label="Next question"]').click();
  await f5.locator('.dck-ask-submit').click();
  await p.waitForFunction(() => window.__sent.length === 1, null, { timeout: 6000 });
  await p.waitForFunction(() => document.querySelector('.dck-ask-note').textContent === 'Answers sent', null, { timeout: 8000 });
  const hsent = await p.evaluate(() => ({ sent: window.__sent.slice(), clicks: window.__clicks, box: document.getElementById('main').value }));
  assert.strictEqual(hsent.sent.length, 1, 'sent exactly once');
  assert.ok(hsent.sent[0].indexOf('[DeepSeek Kit]') >= 0 && hsent.sent[0].indexOf('Web application') > 0, 'with the context attached: ' + hsent.sent[0].slice(0, 200));
  assert.strictEqual(hsent.clicks, 0, 'no fallback click');
  assert.strictEqual(hsent.box, '');
  ok('Send straight away: Hidden mode, context due and a slow composer clear still ends as sent');

  // A send that does not happen (the site ignores both Enter and the button): deleting the message by hand is not "sent"
  await ctx.unroute('https://chat.deepseek.com/**');
  await ctx.route('https://chat.deepseek.com/**', (r) => r.fulfill({ contentType: 'text/html', body: page('dead') }));
  await p.goto('https://chat.deepseek.com/a/chat/s/1');
  await p.waitForSelector('.dck-ask .dck-ask-opt');
  const f6 = p.locator('.dck-vis[data-kind=ask]').first();
  await f6.locator('.dck-ask-opt', { hasText: 'Web application' }).click();
  await p.waitForFunction(() => document.querySelector('.dck-ask-progress').textContent === '2 of 3');
  await f6.locator('[aria-label="Next question"]').click();
  await f6.locator('.dck-ask-submit').click();
  await p.waitForTimeout(400);
  await p.focus('#main');
  await p.keyboard.press('Control+A');
  await p.keyboard.press('Backspace'); // you delete the unsent message yourself
  await p.waitForTimeout(2800);
  const dead = await p.evaluate(() => ({ note: document.querySelector('.dck-ask-note').textContent, clicks: window.__clicks, sent: window.__sent.length }));
  assert.ok(!/Answers sent/.test(dead.note), 'not marked as sent: ' + dead.note);
  assert.strictEqual(dead.clicks, 0, 'and no send button click after you deleted it');
  assert.strictEqual(dead.sent, 0, 'nothing was sent');
  assert.ok(await f6.locator('textarea').isEnabled(), 'the active question is unlocked again');
  await f6.locator('[aria-label="Previous question"]').click();
  await f6.locator('[aria-label="Previous question"]').click();
  assert.ok(await f6.locator('input[type=radio]').first().isEnabled(), 'earlier questions are unlocked too');
  assert.ok(await f6.locator('.dck-ask-opt', { hasText: 'Web application' }).locator('input').isChecked(), 'unsent answer is retained');
  ok('Send straight away: deleting an unsent message by hand does not mark the form as sent');

  // there is no Questions section any more: forms are always drawn, and Send answers straight away lives under Messages
  await settingsTab(p, 'Messages');
  assert.strictEqual(await p.locator('.dck-acchead:has-text("Questions")').count(), 0, 'no Questions section');
  assert.strictEqual(await p.locator('.dck-setrow:has-text("Draw question forms")').count(), 0, 'no switch for drawing the forms');
  assert.strictEqual(await p.locator('.dck-setrow:has-text("Send answers straight away")').count(), 1, 'Send answers straight away is under Messages');
  await close(p);
  assert.ok(await p.locator('.dck-vis[data-kind=ask]').count() > 0, 'the forms are still drawn');
  ok('question forms: always drawn, one switch under Messages');
  assert.deepStrictEqual(Array.from(hosts).filter((h) => h !== 'chat.deepseek.com'), [], 'no outside requests');
  await ctx.close();
}

// ---------- Lists in the message box (Shift+Enter)
async function listKeys() {
  const html = `<body style="background:#151517;color:#eee;margin:0"><div style="border-radius:20px;background:#2b2b2e;padding:16px;width:700px;margin:20px"><textarea id="main" rows="6" style="width:100%"></textarea></div><script>window.__inputs=0;window.__shiftEnter=0;window.__enter=0;var m=document.getElementById("main");m.addEventListener("input",function(){window.__inputs++});m.addEventListener("keydown",function(e){if(e.key==="Enter"&&e.shiftKey)window.__shiftEnter++;if(e.key==="Enter"&&!e.shiftKey)window.__enter++});</script></body>`;
  const ctx = await launch(1000, 700);
  const p = await open(ctx, html);
  await p.waitForSelector('#dck-fab');
  const val = () => p.inputValue('#main');
  const reset = async () => { await p.fill('#main', ''); await p.evaluate(() => { window.__shiftEnter = 0; window.__enter = 0; }); await p.click('#main'); };
  const typeLines = async (s) => { await p.keyboard.type(s); };

  // on by default: Shift+Enter continues the list
  await reset();
  await typeLines('1. one');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '1. one\n2. ', 'on by default');
  ok('lists: on by default');

  // switched off: Shift+Enter is the ordinary newline
  await settingsTab(p, 'Messages');
  await toggle(p, 'Continue lists with Shift+Enter');
  await close(p);
  await reset();
  await typeLines('1. one');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '1. one\n', 'off when switched off');
  ok('lists: switched off, Shift+Enter is the plain newline');

  await p.click('#dck-fab'); // the Messages section is still open from the first visit
  await p.click('[role=tab]:has-text("Settings")');
  await toggle(p, 'Continue lists with Shift+Enter');
  await close(p);

  // numbered list: continue, continue, then leave
  await reset();
  await typeLines('1. one');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '1. one\n2. ');
  assert.strictEqual(await p.evaluate(() => { const m = document.getElementById('main'); return m.selectionStart === m.value.length && m.selectionEnd === m.value.length; }), true, 'caret after the new marker');
  await typeLines('two');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '1. one\n2. two\n3. ');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '1. one\n2. two\n', 'a second press on the empty item leaves the list');
  await typeLines('after');
  assert.strictEqual(await val(), '1. one\n2. two\nafter');
  assert.strictEqual(await p.evaluate(() => window.__shiftEnter), 0, 'the site never saw those Shift+Enter presses (no double newline)');
  assert.ok(await p.evaluate(() => window.__inputs) >= 8, 'the page saw real input events');
  ok('lists: numbered list continues, and a second Shift+Enter leaves it');

  // undo works
  await reset();
  await typeLines('1. one');
  await p.keyboard.press('Shift+Enter');
  await p.keyboard.press('Control+z');
  assert.strictEqual(await val(), '1. one', 'Ctrl+Z undoes the continuation');
  ok('lists: Ctrl+Z undoes it');

  // bullets and quotes, nested indent
  for (const [start, expect] of [['- a', '- a\n- '], ['* a', '* a\n* '], ['  - nested', '  - nested\n  - '], ['> q', '> q\n> '], ['9. nine', '9. nine\n10. ']]) {
    await reset();
    await typeLines(start);
    await p.keyboard.press('Shift+Enter');
    assert.strictEqual(await val(), expect, 'continues ' + JSON.stringify(start));
  }
  ok('lists: bullets, quotes, nested lines and number rollover');

  // everything else keeps the normal behaviour
  await reset();
  await typeLines('hello');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), 'hello\n');
  assert.strictEqual(await p.evaluate(() => window.__shiftEnter), 1, 'not a list: the site sees Shift+Enter as usual');
  await reset();
  await typeLines('```');
  await p.keyboard.press('Shift+Enter');
  await typeLines('- code');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '```\n- code\n', 'inside a code fence nothing is added');
  await reset();
  await typeLines('1. one two');
  for (let i = 0; i < 4; i++) await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '1. one\n two', 'with the caret mid-line it is the plain newline');
  await reset();
  await typeLines('1. one');
  await p.keyboard.press('Enter');
  assert.strictEqual(await val(), '1. one\n', 'plain Enter is not touched (no list item added)');
  assert.strictEqual(await p.evaluate(() => window.__enter), 1, 'and still reaches the site');
  ok('lists: ordinary text, code fences, mid-line caret and plain Enter are untouched');

  // switching it off again (the Messages section is still open from before)
  await p.click('#dck-fab');
  await toggle(p, 'Continue lists with Shift+Enter');
  await close(p);
  await reset();
  await typeLines('1. one');
  await p.keyboard.press('Shift+Enter');
  assert.strictEqual(await val(), '1. one\n', 'off again');
  ok('lists: the setting switches it off');
  assert.deepStrictEqual(p.errs, [], 'no page errors');
  await ctx.close();
}

// ---------- reasoning fold
const chevOpen = openHTML.match(/<div class="ds-icon" style="font-size: 14px[^>]*>.*?<\/svg><\/div>/s)[0];
const chevClosed = closedHTML.match(/<div class="ds-icon _3d79d66"[^>]*>.*?<\/svg><\/div>/s)[0];
const longText=Array.from({length:12},(_,i)=>`<p class="ds-markdown-paragraph"><span class="">Reasoning paragraph ${i} - ${'words '.repeat(40)}</span></p>`).join('');
// "think content" like the site: several .ds-think-content children plus search rows (as described in the notes)
const stepHTML=`<div class="e1675d8b ds-think-content _767406f"><div class="ds-markdown">${longText}</div></div><div class="_60aa7fb"><span>Found 9 web pages</span></div><div class="e4c3fd02"><span>Read 3 pages</span></div>`;
const head=openHTML.slice(0,openHTML.indexOf('<div class="e1675d8b'));          // header + spacer c2b72bb8
const tail='<div class="_8f7678d"></div></div>';
const PAGE=`<!doctype html><html class="dark"><head><style>.ds-think-content{margin:0}</style>
<script>
window.STEP=${JSON.stringify(stepHTML)}; window.heights=[]; window.siteClicks=0; window.errs=[];
window.addEventListener('error',e=>errs.push(e.message));
// the "site": a React-like toggle on the header row (handler on a descendant, like a real one)
function build(label,open){ const d=document.createElement('div'); d.innerHTML=${JSON.stringify(head)}+(${JSON.stringify(stepHTML)}*0||'')+${JSON.stringify(tail)};
  const block=d.firstElementChild; block.querySelector('span._5255ff8').textContent=label;
  const row=block.querySelector('._5ab5d64'); const spacer=block.querySelector('._8f7678d');
  const steps=()=>Array.from(block.querySelectorAll(':scope > .ds-think-content, :scope > ._60aa7fb, :scope > .e4c3fd02'));
  const addSteps=()=>{ const t=document.createElement('div'); t.innerHTML=${JSON.stringify(stepHTML)}; Array.from(t.children).forEach(n=>block.insertBefore(n,spacer)); };
  const setChev=(o)=>{ const t=document.createElement('div'); t.innerHTML=o?${JSON.stringify(chevOpen)}:${JSON.stringify(chevClosed)}; row.lastElementChild.replaceWith(t.firstElementChild); };
  if(open){ addSteps(); setChev(true);} else setChev(false);
  row.addEventListener('click',()=>{ siteClicks++; if(steps().length){ steps().forEach(n=>n.remove()); setChev(false);} else { addSteps(); setChev(true);} });
  block.__open=()=>steps().length>0; return block; }
function addMessage(key,label,open){ const item=document.createElement('div'); item.setAttribute('data-virtual-list-item-key',String(key)); const m=document.createElement('div'); m.className='ds-message'; m.append(build(label,open)); item.append(m); document.getElementById('list').append(item); return item; }
window.build=build; window.addMessage=addMessage;
</script></head><body style="background:#151517;color:#ddd;font-family:sans-serif;width:640px;padding:20px"><textarea></textarea><div id="list"></div></body></html>`;

async function fold() {
  const ctx = await launch(900, 900);
  const p = await open(ctx, PAGE, 'https://chat.deepseek.com/a/chat/s/A');
  const perr = p.errs;
  const results = [];
  const chk = (n, c, d) => { results.push([c, n, d || '']); };
 const H=(k)=>p.evaluate((k)=>Math.round(document.querySelector('[data-virtual-list-item-key="'+k+'"] [style*="--collapsible"]').getBoundingClientRect().height),k);
 const vis=(k)=>p.evaluate((k)=>Array.from(document.querySelectorAll('[data-virtual-list-item-key="'+k+'"] .ds-think-content')).some(n=>n.getBoundingClientRect().height>0),k);
 const hdr=(k)=>p.locator('[data-virtual-list-item-key="'+k+'"] ._245c867');
 await p.evaluate(()=>{ addMessage(1,'Thought for 12 seconds',true); addMessage(2,'Thought for 3 seconds',false); });
 const open0=await H(1), closed0=await H(2);
 chk('C1 fold off: open block much taller than site-closed one',open0>closed0*3,`open ${open0}px, closed ${closed0}px`);
 // turn the setting on through the real UI
 await p.click('#dck-fab'); await p.click('[role=tab]:has-text("Settings")'); await p.locator('.dck-acchead:has-text("Messages")').click();
 await p.locator('.dck-setrow:has-text("Collapse reasoning") .dck-switch').click(); await p.waitForTimeout(250); await p.click('#dck-drawer [aria-label="Close panel"]');
 chk('C2 fold on: open block folds to the closed height, text hidden',(await H(1))===closed0 && !(await vis(1)),`${await H(1)}px vs closed ${closed0}px`);
 const c0=await p.evaluate(()=>siteClicks);
 await hdr(1).click({position:{x:30,y:12}}); await p.waitForTimeout(150);
 chk('C3a first header click unfolds and the site handler is NOT called',(await H(1))===open0 && (await p.evaluate(()=>siteClicks))===c0,`height ${await H(1)}, siteClicks ${await p.evaluate(()=>siteClicks)}`);
 await hdr(1).click({position:{x:30,y:12}}); await p.waitForTimeout(150);
 chk('C3b second click reaches the site (it closes the block)',(await p.evaluate(()=>siteClicks))===c0+1 && (await H(1))===closed0,`siteClicks ${await p.evaluate(()=>siteClicks)}, height ${await H(1)}`);
 await hdr(1).click({position:{x:30,y:12}}); await p.waitForTimeout(150);
 chk('C3c third click: site opens it, stays open',(await H(1))===open0,`height ${await H(1)}`);
 // C4 site-closed block opened by the site
 await hdr(2).click({position:{x:30,y:12}}); await p.waitForTimeout(150);
 chk('C4 site-closed block opened by the site is not re-hidden',(await H(2))>closed0*3 && await vis(2),`height ${await H(2)}`);
 // C5 rebuilt message keeps open state
 await p.evaluate(()=>{ const old=document.querySelector('[data-virtual-list-item-key="1"]'); const n=addMessage(1,'Thought for 12 seconds',true); old.remove(); document.getElementById('list').prepend(n); });
 await p.waitForTimeout(300);
 chk('C5 rebuilt message keeps the block you opened open',(await H(1))===open0,`height ${await H(1)}`);
 // C6 new streaming block: never grows
 await p.evaluate(()=>{ window.__h=[]; const item=addMessage(3,'Thinking...',false); const block=item.querySelector('[style*="--collapsible"]'); const ro=new ResizeObserver(()=>__h.push(Math.round(block.getBoundingClientRect().height))); ro.observe(block);
   setTimeout(()=>{ const spacer=block.querySelector('._8f7678d'); const t=document.createElement('div'); t.innerHTML=STEP; Array.from(t.children).forEach(n=>block.insertBefore(n,spacer)); },100); });
 await p.waitForTimeout(500);
 const hs=await p.evaluate(()=>__h); chk('C6 block that starts streaming never grows past the header',Math.max(...hs)<=closed0+2,'heights seen '+JSON.stringify(hs));
 // C7 site rewrites <html class>
 await p.evaluate(()=>{ document.documentElement.className='light'; }); await p.waitForTimeout(700);
 await p.evaluate(()=>addMessage(4,'Thought for 5 seconds',true)); await p.waitForTimeout(300);
 chk('C7 fold survives the site rewriting the html class',(await H(4))===closed0,`new open block is ${await H(4)}px (closed ${closed0})`);
 // C8 other chat, same item key
 await p.evaluate(()=>{ history.pushState({},'','/a/chat/s/B'); document.getElementById('list').textContent=''; addMessage(1,'Thought for 9 seconds',true); }); await p.waitForTimeout(700);
 chk('C8 different chat, same item key: block stays folded',(await H(1))===closed0,`height ${await H(1)} (open would be ${open0})`);
 chk('C9 no page errors',perr.length===0&&(await p.evaluate(()=>errs.length))===0,JSON.stringify(perr));

  const bad = results.filter((r) => !r[0]);
  results.forEach((r) => console.log((r[0] ? 'ok  ' : 'FAIL') + ' reasoning fold ' + r[1] + (r[0] ? '' : ' | ' + r[2])));
  await ctx.close();
  assert.strictEqual(bad.length, 0, bad.length + ' fold check(s) failed');
}

// ---------- live reasoning timer
const thinkingHTML = fx('reasoning-thinking.html');
const TPAGE = `<!doctype html><html class="dark"><body style="background:#151517;color:#ddd;font-family:sans-serif;width:640px;padding:20px"><textarea></textarea><div id="list">
<div data-virtual-list-item-key="boot"><div class="ds-message">${thinkingHTML}</div></div></div><script>
window.errs=[]; window.addEventListener('error',e=>errs.push(e.message));
window.addThinking=(key,more)=>{ const item=document.createElement('div'); item.setAttribute('data-virtual-list-item-key',String(key)); const m=document.createElement('div'); m.className='ds-message'; m.innerHTML=${JSON.stringify(thinkingHTML)};
  if(more) m.querySelector('.ds-markdown-paragraph span').textContent='x'.repeat(300); item.append(m); document.getElementById('list').append(item); };
window.finish=(key)=>{ document.querySelector('[data-virtual-list-item-key="'+key+'"] span._5255ff8').textContent='Thought for 5 seconds'; };
</script></body></html>`;

async function thinkTimer() {
  const ctx = await launch(900, 900);
  const p = await open(ctx, TPAGE, 'https://chat.deepseek.com/a/chat/s/T');
  const results = [];
  const chk = (n, c, d) => { results.push([c, n, d || '']); };
  const T = (k) => p.evaluate((k) => { const t = document.querySelector('[data-virtual-list-item-key="' + k + '"] .dck-think-timer'); return t ? t.textContent : null; }, k);
  await p.waitForTimeout(1500);
  chk('T1 a block already thinking when the page loaded gets no clock (start unknown)', (await T('boot')) === null, String(await T('boot')));
  await p.waitForTimeout(3500); // past the first seconds after load
  await p.evaluate(() => addThinking(1)); await p.waitForTimeout(400);
  chk('T2 a block that starts thinking now gets a clock at 0s', (await T(1)) === '0s', String(await T(1)));
  chk('T3 the clock sits right after the Thinking label, not inside it', await p.evaluate(() => { const t = document.querySelector('[data-virtual-list-item-key="1"] .dck-think-timer'); return !!t && t.previousElementSibling.matches('span._5255ff8') && t.parentElement.matches('._5ab5d64'); }));
  await p.waitForTimeout(2200);
  chk('T4 it counts up in seconds', /^[23]s$/.test(await T(1)), String(await T(1)));
  chk('T5 the shimmer label is untouched', await p.evaluate(() => document.querySelector('[data-virtual-list-item-key="1"] span._5255ff8').firstChild.nodeValue === 'Thinking'));
  const look = await p.evaluate(() => { const b = document.querySelector('[data-virtual-list-item-key="1"]'); const t = getComputedStyle(b.querySelector('.dck-think-timer')), l = getComputedStyle(b.querySelector('span._5255ff8')); return { same: t.color === l.color && t.fontSize === l.fontSize, opacity: t.opacity }; });
  chk('T5b the clock has the label\'s size and colour, fully opaque', look.same && look.opacity === '1', JSON.stringify(look));
  await p.evaluate(() => document.documentElement.setAttribute('data-dck-fold', '')); await p.waitForTimeout(200);
  const folded = await p.evaluate(() => { const t = document.querySelector('[data-virtual-list-item-key="1"] .dck-think-timer'); const r = t.getBoundingClientRect(); const body = document.querySelector('[data-virtual-list-item-key="1"] .ds-think-content'); return { w: r.width, h: r.height, bodyH: body.getBoundingClientRect().height }; });
  chk('T6 the clock stays visible while the block is folded', folded.w > 0 && folded.h > 0 && folded.bodyH === 0, JSON.stringify(folded));
  await p.evaluate(() => document.documentElement.removeAttribute('data-dck-fold'));
  await p.evaluate(() => finish(1)); await p.waitForTimeout(300);
  chk('T7 the clock is gone once the site says "Thought for N seconds"', (await T(1)) === null, String(await T(1)));
  await p.evaluate(() => addThinking(2, true)); await p.waitForTimeout(1500);
  chk('T8 a block that already holds lots of text when first seen gets no clock', (await T(2)) === null, String(await T(2)));
  chk('T9 no page errors', p.errs.length === 0 && (await p.evaluate(() => errs.length)) === 0, JSON.stringify(p.errs));

  const bad = results.filter((r) => !r[0]);
  results.forEach((r) => console.log((r[0] ? 'ok  ' : 'FAIL') + ' reasoning timer ' + r[1] + (r[0] ? '' : ' | ' + r[2])));
  await ctx.close();
  assert.strictEqual(bad.length, 0, bad.length + ' timer check(s) failed');
}


// ---------- drawer organization ----------
async function drawerOrganization() {
  const ctx = await launch(1000, 900);
  const p = await open(ctx, '<body><textarea></textarea></body>');
  await p.click('#dck-fab');
  const button = name => p.getByRole('button', { name, exact: true });
  const dialog = name => p.getByRole('dialog', { name, exact: true });
  await button('New category').click();
  await p.fill('[aria-label="Category name"]', 'Writing');
  await dialog('New category').getByRole('button', { name: 'Save' }).click();
  await button('New prompt').click();
  await p.fill('[aria-label="Prompt name"]', 'Abandoned');
  await dialog('New prompt').getByRole('button', { name: 'Cancel' }).click();
  assert.strictEqual(await p.locator('[aria-label="Edit Abandoned prompt"]').count(), 0);
  for (const name of ['Alpha', 'Beta']) {
    await button('New prompt').click();
    await p.fill('[aria-label="Prompt name"]', name);
    await p.fill('[aria-label="Prompt text"]', name + ' content');
    await p.selectOption('[aria-label="Category"]', 'Writing');
    await dialog('New prompt').getByRole('button', { name: 'Save' }).click();
  }
  const names = () => p.locator('[data-category="Writing"] .dck-name').allTextContents();
  const handle = name => p.locator('[aria-label="Reorder ' + name + ' prompt"]');
  const row = name => p.locator('[data-category="Writing"] .dck-rowcard').filter({ has: handle(name) });
  const drag = async (from, to, after) => {
    const target = row(to);
    const box = await target.boundingBox();
    await handle(from).dragTo(target, { targetPosition: { x: Math.floor(box.width / 2), y: after ? Math.floor(box.height * .75) : Math.floor(box.height * .25) } });
    assert.strictEqual(await p.locator('.dck-drop-before, .dck-drop-after, .dck-drop-append').count(), 0, 'no stale insertion line');
  };
  assert.deepStrictEqual(await names(), ['Alpha', 'Beta']);
  await drag('Alpha', 'Beta', true);
  assert.deepStrictEqual(await names(), ['Beta', 'Alpha'], 'first to second, lower half');
  await drag('Alpha', 'Beta', false);
  assert.deepStrictEqual(await names(), ['Alpha', 'Beta'], 'second to first, upper half');
  await handle('Alpha').press('Alt+ArrowDown');
  assert.deepStrictEqual(await names(), ['Beta', 'Alpha'], 'keyboard down');
  await handle('Alpha').press('Alt+ArrowUp');
  assert.deepStrictEqual(await names(), ['Alpha', 'Beta'], 'keyboard up');
  await drag('Alpha', 'Beta', true);
  assert.deepStrictEqual(await names(), ['Beta', 'Alpha']);
  await button('Writing category').click();
  assert.strictEqual(await p.locator('[aria-label="Edit Beta prompt"]').count(), 0);
  await button('Writing category').click();
  assert.deepStrictEqual(await names(), ['Beta', 'Alpha']);
  await button('Preview').click();
  const prefix = await p.locator('.dck-preview .dck-pre').textContent();
  assert.ok(prefix.indexOf('Alpha content') >= 0 && prefix.indexOf('Alpha content') < prefix.indexOf('Beta content'), 'visual order must not alter injection order');
  await button('Close preview').click();
  await button('General category').click();
  await handle('Beta').dragTo(p.locator('[data-category="General"] .dck-category-head'));
  assert.strictEqual(await p.locator('[data-category="General"] [aria-label="Edit Beta prompt"]').count(), 1, 'drop into collapsed category expands it');
  await p.getByRole('tab', { name: /Memory/ }).click();
  await button('About Use memory').click();
  assert.ok(await p.getByText(/Include active memories and memory instructions/).isVisible());
  await button('New note').click();
  const noteEditor = dialog('New note');
  const keyInput = noteEditor.getByRole('textbox', { name: 'Title', exact: true });
  const valueInput = noteEditor.getByRole('textbox', { name: 'Memory', exact: true });
  await noteEditor.getByRole('button', { name: 'Save', exact: true }).click();
  assert.ok(await noteEditor.isVisible(), 'empty note must not be saved');
  await keyInput.fill('test');
  await valueInput.fill('note');
  assert.strictEqual(await keyInput.inputValue(), 'test', 'key survives focusing the value');
  assert.strictEqual(await valueInput.inputValue(), 'note', 'value survives autofocus');
  await noteEditor.getByRole('button', { name: 'Save', exact: true }).click();
  await noteEditor.waitFor({ state: 'detached', timeout: 3000 });
  assert.ok(await button('Edit test').isVisible(), 'saved note appears after the editor closes');
  assert.strictEqual(await p.locator('#dck-drawer > [inert]').count(), 0, 'drawer is interactive again');
  await p.getByRole('tab', { name: /Snippets/ }).click();
  await button('New category').click();
  await p.fill('[aria-label="Category name"]', 'Tools');
  await dialog('New category').getByRole('button', { name: 'Save' }).click();
  await button('New snippet').click();
  await p.fill('[aria-label="Snippet name"]', 'example');
  await p.fill('[aria-label="Snippet text"]', 'content');
  await p.selectOption('[aria-label="Category"]', 'Tools');
  await dialog('New snippet').getByRole('button', { name: 'Save' }).click();
  await button('Tools category').click();
  await p.fill('[aria-label="Search snippets"]', 'example');
  assert.ok(await button('Edit /example').isVisible());
  await p.fill('[aria-label="Search snippets"]', '');
  assert.strictEqual(await button('Edit /example').count(), 0, 'search preserves collapsed state');
  await p.getByRole('tab', { name: /Prompts/ }).click();
  await button('Manage Writing category').click();
  p.once('dialog', d => d.accept());
  await dialog('Manage category').getByRole('button', { name: 'Delete' }).click();
  assert.strictEqual(await p.locator('[data-category="Writing"]').count(), 0);
  assert.strictEqual(await p.locator('[data-category="General"] [aria-label="Edit Alpha prompt"]').count(), 1);
  await ctx.close();
  ok('drawer organization: categories, editors, reorder, drag, collapse and search');
}

// ---------- two tabs: a save in one tab must not be overwritten by a tab that was opened earlier
async function twoTabs() {
  const ctx = await launch(1000, 900);
  const PAGE = '<body><textarea></textarea></body>';
  const memTab = (p) => p.locator('[role=tab]:has-text("Memory")');
  const B = await open(ctx, PAGE); // opened first, so it holds the older copy of the notes
  const A = await open(ctx, PAGE);
  await A.click('#dck-fab');
  await memTab(A).click();
  await A.getByRole('button', { name: 'New note', exact: true }).click();
  await A.fill('[aria-label="Title"]', 'my city');
  await A.fill('[aria-label="Memory"]', 'Sample City');
  await A.getByRole('dialog', { name: 'New note' }).getByRole('button', { name: 'Save' }).click();
  await B.waitForFunction(() => { const t = Array.from(document.querySelectorAll('[role=tab]')).find((x) => x.textContent.indexOf('Memory') === 0); return !!t && /1$/.test(t.textContent); }, null, { timeout: 3000 });
  ok('a note added in one tab shows up in the other without a reload');
  const sw = 'input[aria-label="Enable DeepSeek Kit"]';
  await B.evaluate((s) => { document.querySelector(s).click(); document.querySelector(s).click(); }, sw); // a save from the tab that was open earlier
  await B.waitForTimeout(300);
  const C = await open(ctx, PAGE);
  const txt = (await memTab(C).textContent()).trim();
  assert.ok(/1$/.test(txt), 'the note was lost after the other tab saved (tab shows "' + txt + '")');
  assert.ok(await C.locator(sw).isChecked(), 'switch state');
  ok('a save in the older tab does not erase the new note');
  await ctx.close();
}

// ---------- First message memory notes: what really goes out, with every prompt switched off
// The mocked chat page behaves like the site for sending: Enter records the box's text in window.__sent and clears the box,
// and a message sent from the new-chat screen moves the page to a chat address, as the real site does.
async function firstMessageMemory() {
  const ctx = await launch(1000, 900);
  const MARK = '[DeepSeek Kit]';
  const PAGE = '<body><textarea></textarea><script>'
    + 'window.__sent = [];'
    + 'const ta = document.querySelector("textarea");'
    + 'ta.addEventListener("keydown", (e) => {'
    + ' if (e.key !== "Enter" || e.shiftKey) return;'
    + ' e.preventDefault();'
    + ' if (!ta.value.trim()) return;'
    + ' window.__sent.push(ta.value);'
    + ' const msg = document.createElement("div"); msg.className = "ds-message"; msg.textContent = ta.value; document.body.insertBefore(msg, ta);'
    + ' Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(ta, "");'
    + ' ta.dispatchEvent(new Event("input", { bubbles: true }));'
    + ' if (location.pathname === "/") history.pushState({}, "", "/a/chat/s/" + Date.now());'
    + '});'
    + '</script></body>';
  const HOME = 'https://chat.deepseek.com/';
  const sentCount = (p) => p.evaluate(() => window.__sent.length);
  const strip = (p) => p.evaluate(() => document.getElementById('dck-strip').textContent);
  const waitStrip = (p, re) => p.waitForFunction((src) => new RegExp(src).test(document.getElementById('dck-strip').textContent), re.source, { timeout: 4000 });
  const tab = (p, name) => p.locator('[role=tab]:has-text("' + name + '")').click();
  const setMode = async (p, visible) => {
    await p.click('#dck-fab');
    await p.click('#dck-drawer .dck-seg:has-text("' + (visible ? 'Visible' : 'Hidden') + '")');
    await close(p);
  };
  // Types a message and presses Enter. In Visible mode a due context lands in the box first and a second Enter sends it.
  // Returns the text the page received.
  const send = async (p, text, visible, expectContext) => {
    const before = await sentCount(p);
    await p.locator('textarea').click();
    await p.keyboard.type(text);
    await p.keyboard.press('Enter');
    if (visible) {
      await p.waitForTimeout(250);
      const box = await p.locator('textarea').inputValue();
      if (expectContext) {
        assert.ok(box.startsWith(MARK) && box.endsWith(text), 'Visible mode puts the context in the box for review: ' + box);
        assert.strictEqual(await sentCount(p), before, 'Visible mode does not send until you press Enter again');
        await p.keyboard.press('Enter');
      } else {
        assert.strictEqual(box, '', 'nothing is due, so the first Enter sends');
      }
    }
    await p.waitForFunction((n) => window.__sent.length > n, before, { timeout: 6000 });
    return (await p.evaluate(() => window.__sent))[before];
  };
  const withNotes = (t, label) => {
    assert.ok(t.startsWith(MARK) && t.includes('[End of Instructions]'), label + ': wrapped context: ' + t);
    assert.ok(t.includes('- intro note: Reply in Spanish [id:') && t.includes('- my name: Ana [id:'), label + ': both notes: ' + t);
    assert.ok(t.includes('Instructions (Automatic memory):'), label + ': memory protocol is included: ' + t);
  };
  const plain = (t, text, label) => assert.strictEqual(t, text, label + ': no context: ' + t);

  // Set up automatic memory without any other instructions.
  const p0 = await open(ctx, PAGE, HOME);
  await p0.click('#dck-fab');
  for (const name of ['Default', 'Visuals', 'Questions']) await p0.locator('input[aria-label="Enable ' + name + ' prompt"]').evaluate((el) => el.click());
  await close(p0);
  await settingsTab(p0, 'Messages');
  await toggle(p0, 'Follow-up suggestions');
  await close(p0);
  await waitStrip(p0, /Automatic memory/);
  const initial=await send(p0, 'plain', false, true);
  assert.ok(initial.includes('Instructions (Automatic memory):')&&!initial.includes('Memories:'),'empty memory still injects its protocol');
  assert.doesNotMatch(initial, /dck-followups/);

  // ----- one First message note and one Always note
  await p0.click('#dck-fab');
  await tab(p0, 'Memory');
  const addNote = async (key, value, when) => {
    await p0.getByRole('button', { name: 'New note', exact: true }).click();
    await p0.fill('[aria-label="Title"]', key);
    await p0.fill('[aria-label="Memory"]', value);
    await p0.getByRole('dialog', { name: 'New note' }).getByRole('button', { name: 'Save' }).click();
  };
  await addNote('intro note', 'Reply in Spanish', 'first');
  await addNote('my name', 'Ana', 'always');
  await close(p0);
  await p0.close();

  for (const visible of [false, true]) {
    const mode = visible ? 'Visible' : 'Hidden';
    const p = await open(ctx, PAGE, HOME);
    await setMode(p, visible);
    await waitStrip(p, /2 memories/); // the new-chat screen: the first message is due although no prompt is

    // First message, no prompt due: the notes go out
    withNotes(await send(p, 'first question', visible, true), mode + ' first message');
    ok('first-message memory (' + mode + '): the first message carries the notes with every prompt off');

    // The page moves to the chat address; the count is carried over
    await p.waitForFunction(() => location.pathname.indexOf('/a/chat/s/') === 0);
    await p.waitForTimeout(800);
    await waitStrip(p, /Nothing is due/);
    plain(await send(p, 'second question', visible, false), 'second question', mode + ' second message');
    ok('first-message memory (' + mode + '): the second message carries nothing, not even the Always note');

    // Insert now overrides the schedule, in the middle of the chat
    await p.locator('textarea').click();
    await p.keyboard.type('third question');
    await p.click('#dck-fab');
    await p.click('#dck-drawer .dck-foot .dck-btn.primary:has-text("Insert now")');
    const box = await p.locator('textarea').inputValue();
    withNotes(box, mode + ' Insert now (box)');
    assert.ok(box.endsWith('third question'), 'your text stays after the context');
    await close(p);
    await p.locator('textarea').press('Enter');
    await p.waitForFunction(() => window.__sent.length >= 3, null, { timeout: 6000 });
    const third = (await p.evaluate(() => window.__sent))[2];
    withNotes(third, mode + ' Insert now (sent)');
    assert.strictEqual(third.split(MARK).length - 1, 1, 'the context is in the message once');
    ok('first-message memory (' + mode + '): Insert now adds the notes mid-chat, once, and Enter sends them');

    // Back to a new chat: the first message is due again
    await p.evaluate(() => history.pushState({}, '', '/'));
    await p.waitForTimeout(800);
    await waitStrip(p, /2 memories/);
    withNotes(await send(p, 'new chat question', visible, true), mode + ' new chat');
    ok('first-message memory (' + mode + '): a new chat gets the notes again');

    // Reload the chat that new-chat message created: an existing chat is never "first message" again
    await p.waitForFunction(() => location.pathname.indexOf('/a/chat/s/') === 0);
    await p.waitForTimeout(800);
    await p.reload();
    await p.waitForSelector('#dck-fab');
    await waitStrip(p, /Nothing is due/);
    plain(await send(p, 'after reload', visible, false), 'after reload', mode + ' after reload');
    ok('first-message memory (' + mode + '): reloading an existing chat does not send the notes again');
    assert.deepStrictEqual(p.errs, [], 'no page errors');
    await p.close();

    // A chat this profile has no record of (opened from history) counts as started
    const old = await open(ctx, PAGE, 'https://chat.deepseek.com/a/chat/s/never-seen-' + mode.toLowerCase());
    await waitStrip(old, /Nothing is due/);
    plain(await send(old, 'old chat', visible, false), 'old chat', mode + ' unknown existing chat');
    ok('first-message memory (' + mode + '): an existing chat opened for the first time gets nothing');
    assert.deepStrictEqual(old.errs, [], 'no page errors');
    await old.close();
  }
  await ctx.close();
}

// ---------- a new profile has no snippets: the slash picker stays closed
async function noStarters() {
  const ctx = await launch(1000, 900);
  const p = await open(ctx, '<body><textarea></textarea></body>');
  const ta = p.locator('textarea');
  await ta.click();
  await p.keyboard.type('/');
  await p.waitForTimeout(300);
  assert.strictEqual(await p.locator('#dck-picker .dck-pick').count(), 0);
  ok('a new profile has no starter snippets after /');
  await ctx.close();
}

async function settingsInfo() {
  const ctx = await launch(420, 800);
  const p = await open(ctx, openHTML);
  await settingsTab(p, 'Messages');
  const row = (t) => p.locator('.dck-setrow:has-text("' + t + '")');
  const btn = (t) => row(t).locator('.dck-infobtn');
  const visibleHelp = () => p.locator('#dck-drawer .dck-help:visible').count();
  assert.strictEqual(await visibleHelp(), 0, 'no help panel takes space by default');
  assert.strictEqual(await row('Continue lists with Shift+Enter').locator('.dck-infobtn').count(), 0, 'no icon on Continue lists');
  // keyboard: focus the button, Enter opens, Space closes; the switch is untouched
  const before = await row('Insert context on Enter').locator('.dck-switch input').isChecked();
  await btn('Insert context on Enter').focus();
  await p.keyboard.press('Enter');
  assert.strictEqual(await btn('Insert context on Enter').getAttribute('aria-expanded'), 'true');
  assert.strictEqual(await visibleHelp(), 1);
  await p.keyboard.press('Space');
  assert.strictEqual(await btn('Insert context on Enter').getAttribute('aria-expanded'), 'false');
  assert.strictEqual(await visibleHelp(), 0);
  assert.strictEqual(await row('Insert context on Enter').locator('.dck-switch input').isChecked(), before, 'keyboard on the icon never toggles the switch');
  // one panel at a time, and the focused icon keeps focus when it opens
  await btn('Next-message summary').click();
  await btn('Collapse reasoning').click();
  assert.strictEqual(await visibleHelp(), 1, 'only one panel open');
  assert.ok(await p.evaluate(() => document.activeElement && document.activeElement.classList.contains('dck-infobtn')), 'focus stays on the icon');
  // panel stays inside the drawer at a narrow width, in both colour schemes, with readable contrast against its background
  for (const scheme of ['dark', 'light']) {
    await p.emulateMedia({ colorScheme: scheme });
    const r = await p.evaluate(() => {
      const el = document.querySelector('#dck-drawer .dck-help:not([hidden])');
      const d = document.querySelector('#dck-drawer').getBoundingClientRect();
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
      const a = lum(cs.color), c = lum(cs.backgroundColor);
      return { inside: b.left >= d.left && b.right <= d.right, ratio: (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05), shown: b.height > 0 };
    });
    assert.ok(r.shown && r.inside, scheme + ': help panel visible and inside the drawer');
    assert.ok(r.ratio >= 4.5, scheme + ': help text is readable (contrast ' + r.ratio.toFixed(1) + ')');
  }
  ok('Settings information icons: keyboard, single panel, themes');
  await ctx.close();
}

// ---------- Always collapse and the editable line limit
async function alwaysCollapse() {
  const body = (n) => Array.from({ length: n }, (_, i) => 'line ' + (i + 1)).join('\n');
  const ctx = await launch(1000, 900);
  // 2 lines, 10 lines and 30 lines
  const p = await open(ctx, `<body style="background:#111;color:#eee;width:560px">${blk('python', body(2))}${blk('python', body(10))}${blk('python', body(30))}<div style="position:fixed;left:200px;right:200px;bottom:30px;height:90px;border-radius:20px;background:#2b2b2e"><textarea style="width:90%"></textarea></div></body>`);
  await p.waitForSelector('[data-dck-act]');
  const folded = () => p.evaluate(() => Array.from(document.querySelectorAll('pre')).map((pre) => pre.hasAttribute('data-dck-collapsed')));
  assert.deepStrictEqual(await folded(), [false, false, true], 'default: only the block over 20 lines is folded');

  // raise the limit in the drawer: the 30-line block opens again
  await settingsTab(p, 'Code blocks');
  const lines = p.locator('#dck-drawer input[aria-label="Lines before a block collapses"]');
  assert.strictEqual(await lines.inputValue(), '20');
  await lines.fill('50'); await lines.press('Tab');
  await p.waitForTimeout(300);
  assert.deepStrictEqual(await folded(), [false, false, false], 'a 50-line limit folds nothing here');
  // lower it: the 10-line block folds too
  await lines.fill('5'); await lines.press('Tab');
  await p.waitForTimeout(300);
  assert.deepStrictEqual(await folded(), [false, true, true], 'a 5-line limit folds the 10-line and 30-line blocks');
  await lines.fill('50'); await lines.press('Tab');
  await p.waitForTimeout(300);
  assert.deepStrictEqual(await folded(), [false, false, false]);
  ok('the line limit is editable in the drawer and applies at once');

  // Always collapse: every block with a collapse control folds whatever the limit, and the long-block rows grey out
  await toggle(p, 'Always collapse');
  await p.waitForTimeout(300);
  assert.deepStrictEqual(await folded(), [false, true, true], 'a 2-line block has no collapse control, so it stays open');
  assert.ok(await p.locator('#dck-drawer .dck-setrow:has-text("Collapse long blocks") input[type=checkbox]').isDisabled(), 'Collapse long blocks is greyed out');
  assert.ok(await lines.isDisabled(), 'the limit is greyed out');
  // a block that arrives later is folded as well
  await p.evaluate((txt) => { document.querySelector('.cb').insertAdjacentHTML('afterend', '<div class="cb"><div style="display:flex;padding:8px 12px"><span>python</span><div class="acts" style="margin-left:auto;display:flex;gap:16px"><div role="button" class="sb"><svg width="12" height="12"><rect width="12" height="12"/></svg><span class="lb">Copy</span></div></div></div><pre style="margin:0;padding:12px;white-space:pre-wrap"><code class="language-python">' + txt + '</code></pre></div>'); }, body(8));
  await p.waitForFunction(() => document.querySelectorAll('pre')[1].hasAttribute('data-dck-collapsed'), null, { timeout: 4000 });
  // switched off: blocks open again and the limit (50) decides
  await toggle(p, 'Always collapse');
  await p.waitForTimeout(300);
  assert.deepStrictEqual(await folded(), [false, false, false, false], 'off again: nothing is over the 50-line limit');
  assert.ok(!(await lines.isDisabled()), 'the limit is usable again');
  ok('Always collapse folds every block with a collapse control, now and as new ones arrive, and releases them when switched off');
  assert.deepStrictEqual(p.errs, [], 'no page errors');
  await ctx.close();
}

// ---------- A folded block always has a way to open it: Code block tools off, manual choices, toggling the settings
async function collapseRecovery() {
  const body = (n) => Array.from({ length: n }, (_, i) => 'line ' + (i + 1)).join('\n');
  // 2, 10 and 30 lines with a header, then 30 lines with no header at all (nothing of ours can be put on it)
  const html = `<body style="background:#111;color:#eee;width:560px">${blk('python', body(2))}${blk('python', body(10))}${blk('python', body(30))}<pre id="nohead30" style="margin:12px 0;padding:12px">${body(30)}</pre><div style="position:fixed;left:200px;right:200px;bottom:30px;height:90px;border-radius:20px;background:#2b2b2e"><textarea style="width:90%"></textarea></div></body>`;
  const folded = (p) => p.evaluate(() => Array.from(document.querySelectorAll('pre')).map((pre) => pre.hasAttribute('data-dck-collapsed')));
  // folded blocks that have no Expand button; must always be empty
  const stuck = (p) => p.evaluate(() => Array.from(document.querySelectorAll('pre[data-dck-collapsed]')).filter((pre) => { const cb = pre.closest('.cb'); return !cb || !cb.querySelector('[data-dck-act=collapse]'); }).length);
  const controls = (p) => p.evaluate(() => Array.from(document.querySelectorAll('.cb')).map((cb) => cb.querySelectorAll('[data-dck-act=collapse]').length));
  // opens Settings -> Code blocks (without closing it if it is already open), flips one switch, closes the drawer again
  const flip = async (p, row) => {
    await p.click('#dck-fab');
    await p.click('[role=tab]:has-text("Settings")');
    const head = p.locator('.dck-acchead:has-text("Code blocks")');
    if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
    await toggle(p, row);
    await p.waitForTimeout(250);
    await close(p);
    await p.waitForTimeout(150);
  };
  const click = (p, i) => p.locator('.cb').nth(i).locator('[data-dck-act=collapse]').click();
  const start = async () => { const ctx = await launch(1000, 900); const p = await open(ctx, html); await p.waitForSelector('[data-dck-act]'); await p.waitForTimeout(300); return { ctx, p }; };

  // 1. Always collapse, then Code block tools off, then on
  {
    const { ctx, p } = await start();
    assert.deepStrictEqual(await folded(p), [false, false, true, false], 'start: the 30-line block is folded; the headerless block has nothing to expand it with, so it is not');
    await flip(p, 'Always collapse');
    assert.deepStrictEqual(await folded(p), [false, true, true, false], 'Always collapse folds every block with a control');
    assert.strictEqual(await stuck(p), 0);
    await flip(p, 'Code block tools');
    assert.deepStrictEqual(await folded(p), [false, false, false, false], 'tools off: nothing stays folded');
    assert.strictEqual(await p.locator('[data-dck-act]').count(), 0, 'and our buttons are gone');
    assert.strictEqual(await stuck(p), 0, 'no folded block without an Expand button');
    await p.waitForTimeout(500);
    assert.deepStrictEqual(await folded(p), [false, false, false, false], 'new page activity does not fold them again while tools are off');
    await flip(p, 'Code block tools');
    assert.deepStrictEqual(await folded(p), [false, true, true, false], 'tools on: the Always collapse rule applies again');
    assert.deepStrictEqual(await controls(p), [0, 1, 1], 'one Expand button per folded block, no duplicates');
    assert.strictEqual(await stuck(p), 0);
    ok('Always collapse + Code block tools off/on: nothing is left folded without a button, and the rule comes back');
    assert.deepStrictEqual(p.errs, [], 'no page errors');
    await ctx.close();
  }

  // 2. Collapse long blocks + Code block tools off/on, and what you did by hand
  {
    const { ctx, p } = await start();
    await flip(p, 'Code block tools');
    assert.deepStrictEqual(await folded(p), [false, false, false, false], 'tools off releases the auto-folded 30-line block');
    assert.strictEqual(await stuck(p), 0);
    await flip(p, 'Code block tools');
    assert.deepStrictEqual(await folded(p), [false, false, true, false], 'tools on: the 20-line rule applies again');
    assert.strictEqual(await stuck(p), 0);
    // by hand: fold the 10-line block, open the 30-line one
    await click(p, 1); await click(p, 2);
    assert.deepStrictEqual(await folded(p), [false, true, false, false]);
    await flip(p, 'Code block tools');
    assert.deepStrictEqual(await folded(p), [false, false, false, false], 'tools off releases blocks you folded yourself as well');
    assert.strictEqual(await stuck(p), 0);
    await flip(p, 'Code block tools');
    assert.deepStrictEqual(await folded(p), [false, true, false, false], 'tools on: your choices are back (10-line folded, 30-line left open), the rule does not override them');
    assert.deepStrictEqual(await controls(p), [0, 1, 1]);
    ok('Collapse long blocks + Code block tools off/on: manual folds and manual expansions both survive');
    assert.deepStrictEqual(p.errs, [], 'no page errors');
    await ctx.close();
  }

  // 3. Collapse long blocks off and on again folds the blocks again; manual choices stay as they are
  {
    const { ctx, p } = await start();
    assert.deepStrictEqual(await folded(p), [false, false, true, false]);
    await flip(p, 'Collapse long blocks');
    assert.deepStrictEqual(await folded(p), [false, false, false, false], 'off: the folded block opens');
    await flip(p, 'Collapse long blocks');
    assert.deepStrictEqual(await folded(p), [false, false, true, false], 'on again: it folds again (it is not skipped as already handled)');
    assert.strictEqual(await stuck(p), 0);
    await click(p, 2);
    assert.deepStrictEqual(await folded(p), [false, false, false, false], 'you open it: it stays open');
    await p.waitForTimeout(400);
    assert.deepStrictEqual(await folded(p), [false, false, false, false]);
    await flip(p, 'Collapse long blocks'); await flip(p, 'Collapse long blocks');
    assert.deepStrictEqual(await folded(p), [false, false, false, false], 'off and on again: a block you opened stays open');
    await click(p, 1);
    assert.deepStrictEqual(await folded(p), [false, true, false, false], 'you fold the 10-line block');
    await flip(p, 'Collapse long blocks');
    assert.deepStrictEqual(await folded(p), [false, true, false, false], 'turning the setting off leaves a block you folded alone');
    assert.strictEqual(await stuck(p), 0);
    await flip(p, 'Collapse long blocks');
    assert.deepStrictEqual(await folded(p), [false, true, false, false]);
    ok('Collapse long blocks off/on re-applies the rule; manual folds and expansions are kept');
    assert.deepStrictEqual(p.errs, [], 'no page errors');
    await ctx.close();
  }
}

(async () => {
  try {
    await codeBlocks();
    await smarterInteractions();
    await alwaysCollapse();
    await collapseRecovery();
    await lineNumbers();
    await fab();
    await streamingCopy();
    await toolbarChips();
    await visuals();
    await mirror();
    await mdPreview();
    await askForms();
    await listKeys();
    await fold();
    await thinkTimer();
    await twoTabs();
    await firstMessageMemory();
    await drawerOrganization();
    await noStarters();
    await settingsInfo();
  } catch (e) {
    console.error('FAIL:', e.stack || e.message);
    process.exit(1);
  }
  console.log('\nall e2e tests passed');
  process.exit(0);
})();
