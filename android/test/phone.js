// Runs the assembled build/assets/kit.js on a mock chat page in a phone-sized Chromium (not an Android WebView).
const fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium, devices } = require('playwright');
const kit = fs.readFileSync(path.join(__dirname, '../build/assets/kit.js'), 'utf8');
const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#151517;color:#eee;font:15px sans-serif">
<div id="log"></div><div style="position:fixed;left:8px;right:8px;bottom:12px;border-radius:20px;background:#2b2b2e;padding:10px">
<textarea style="width:100%;box-sizing:border-box"></textarea><div style="display:flex;justify-content:flex-end"><div role="button" aria-label="Send" id="send" style="width:32px;height:32px"><svg width="16" height="16"></svg></div></div></div>
<script>window.sent=[];send.onclick=()=>{const t=document.querySelector('textarea');sent.push(t.value);const m=document.createElement('div');m.className='ds-message';m.textContent=t.value;log.append(m);t.value=''}</script>`;
(async () => {
  const b = await chromium.launch(), ctx = await b.newContext(devices['Pixel 7']);
  await ctx.route('https://chat.deepseek.com/**', (r) => r.fulfill({ contentType: 'text/html', body: page }));
  const p = await ctx.newPage(), errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  const inject = async () => {
    await p.evaluate(kit);
    await p.evaluate(() => { const c = new MessageChannel(); window.saved = []; c.port1.onmessage = (e) => saved.push(JSON.parse(e.data)); window.postMessage('dck-port', '*', [c.port2]); });
    await p.waitForSelector('#dck-fab');
  };
  await p.goto('https://chat.deepseek.com/'); await inject();
  console.log('ok  Kit mounts');
  await p.tap('textarea'); await p.fill('textarea', 'hello'); await p.tap('#send');
  await p.waitForFunction(() => sent.length === 1, null, { timeout: 10000 });
  assert(await p.evaluate(() => sent[0].endsWith('hello') && sent[0].length > 20));
  console.log('ok  first message is sent with the default prompt attached');
  await p.tap('#dck-fab');
  const box = await p.locator('#dck-drawer').boundingBox();
  assert(box.width <= 412 && box.x >= 0);
  await p.screenshot({ path: path.join(__dirname, '../build/drawer.png') });
  await p.tap('[role=tab]:has-text("Settings")');
  await p.locator('.dck-acchead:has-text("Backup")').tap();
  await p.locator('button.dck-btn:has-text("Export")').tap();
  await p.waitForFunction(() => saved.length === 1, null, { timeout: 5000 }).catch(async (e) => { console.log(await p.evaluate(() => document.querySelector('#dck-drawer').innerText)); throw e; });
  const f = await p.evaluate(() => saved[0]);
  assert.strictEqual(f.name, 'deepseek-kit.json');
  assert(JSON.parse(Buffer.from(f.data, 'base64').toString()).settings);
  console.log('ok  export reaches the save bridge');
  await p.locator('.dck-acchead:has-text("Messages")').tap();
  const sw = () => p.locator('.dck-setrow:has-text("Collapse reasoning") .dck-switch');
  const state = () => sw().evaluate((n) => (n.matches('input') ? n.checked : n.querySelector('input') ? n.querySelector('input').checked : n.getAttribute('aria-checked')));
  const was = await state(); await sw().tap(); const now = await state(); assert.notStrictEqual(was, now);
  await p.waitForTimeout(500);
  await p.evaluate(() => localStorage.clear()); await p.reload(); await inject();
  await p.tap('#dck-fab'); await p.tap('[role=tab]:has-text("Settings")');
  if (!(await sw().isVisible())) await p.locator('.dck-acchead:has-text("Messages")').tap();
  assert.strictEqual(await state(), now);
  console.log('ok  a changed setting survives reload and localStorage.clear');
  assert.deepStrictEqual(errs, []);
  await b.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
