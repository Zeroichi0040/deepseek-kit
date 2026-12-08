// Behaviour under bad conditions: slow sends, failing storage, corrupt stored data. Boots the real scripts in jsdom.
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const scripts = ['lib.js', 'site.js', 'tables.js', 'visuals.js', 'markdown.js', 'ask.js', 'content.js'].map(read);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (m) => console.log('ok  ' + m);

// opts.get(cb) / opts.set(obj, cb, chrome) replace the storage mock; opts.html is the page body.
async function boot(stored, memories, opts) {
  opts = opts || {};
  const dom = new JSDOM('<!doctype html><body>' + (opts.html || '<div id="composer"><textarea></textarea><div role="button" id="attach"><svg></svg></div><div role="button" id="send"><svg></svg></div></div>') + '</body>', { url: 'https://chat.deepseek.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const saved = {};
  w.chrome = { runtime: {}, storage: { local: {
    get: (keys, cb) => (opts.get ? opts.get(cb, w.chrome) : cb(JSON.parse(JSON.stringify({ dck_settings: stored, dck_memories: memories || [], ...saved })))),
    set: (o, cb) => (opts.set ? opts.set(o, cb, w.chrome) : (Object.assign(saved, o), cb && cb())),
  } } };
  scripts.forEach((s) => w.eval(s));
  await sleep(80);
  const doc = w.document;
  return {
    w, doc, saved, drawer: doc.getElementById('dck-drawer'), ta: doc.querySelector('textarea'),
    type: (el, v) => { Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new w.Event('input', { bubbles: true })); },
    key: (el, k) => { const e = new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; },
    toastText: () => (doc.getElementById('dck-toast') || {}).textContent || '',
  };
}
const hidden = { showInjected: false, defaultEnabled: false, visualsPrompt: false, askPrompt: false, prompts: [{ id: 'p', name: 'C', text: 'Be brief', enabled: true, schedule: 'first' }] };

(async () => {
  // a send the site accepts, but whose box empties slowly: the send button must NOT be pressed too
  {
    const a = await boot(hidden);
    let clicks = 0;
    a.doc.getElementById('send').addEventListener('click', () => clicks++);
    a.ta.addEventListener('keydown', (e) => { e.preventDefault(); setTimeout(() => a.type(a.ta, ''), 1800); });
    a.type(a.ta, 'hello');
    a.key(a.ta, 'Enter');
    await sleep(2400);
    assert.strictEqual(clicks, 0, 'a handled Enter must not trigger a fallback click after the old 1.5 s timeout');
    ok('slow-clearing box: handled Enter is not sent again after 1.5 seconds');
  }
  // a send that never happens: one fallback click only, then a clear message to the user
  {
    const a = await boot(hidden);
    let clicks = 0;
    a.doc.getElementById('send').addEventListener('click', () => clicks++);
    a.type(a.ta, 'hello');
    a.key(a.ta, 'Enter');
    await sleep(3500);
    assert.strictEqual(clicks, 1, 'exactly one fallback click');
    assert.ok(/Could not confirm/.test(a.toastText()), a.toastText());
    ok('unconfirmed send: one fallback, then tells you');
  }
  // the fallback works and the box clears after it
  {
    const a = await boot(hidden);
    a.doc.getElementById('send').addEventListener('click', () => a.type(a.ta, ''));
    a.type(a.ta, 'hello');
    a.key(a.ta, 'Enter');
    await sleep(2200);
    assert.ok(!/Could not/.test(a.toastText()), 'no complaint when the fallback worked');
    ok('fallback send confirmed');
  }
  // storage write failure is reported, once, and shows in Diagnostics
  {
    const a = await boot({}, [], { set: (o, cb, c) => { c.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' }; cb && cb(); c.runtime.lastError = undefined; } });
    a.doc.getElementById('dck-fab').click();
    a.drawer.querySelector('[role=tab]:nth-child(4)').click();
    const accs = Array.from(a.drawer.querySelectorAll('.dck-acchead'));
    a.type(a.ta, 'x'); // any change that saves
    a.w.eval('document.getElementById("dck-fab").click()'); // close
    // toggling a setting saves
    a.w.eval('document.getElementById("dck-fab").click()');
    Array.from(a.drawer.querySelectorAll('[role=tab]')).find((t) => t.textContent.startsWith('Settings')).click();
    Array.from(a.drawer.querySelectorAll('.dck-acchead')).find((h) => h.textContent.startsWith('Messages')).click();
    a.drawer.querySelector('input[type=checkbox]').click();
    await sleep(100);
    assert.ok(/Could not save/.test(a.toastText()), 'toast: ' + a.toastText());
    Array.from(a.drawer.querySelectorAll('.dck-acchead')).find((h) => h.textContent.startsWith('Diagnostics')).click();
    assert.ok(/last write failed: QUOTA_BYTES/.test(a.drawer.textContent), 'Diagnostics shows the error');
    ok('failed storage write: toast and Diagnostics row');
  }
  // A detached composer is not an acknowledgement and must never receive a retry.
  {
    const a = await boot(hidden);
    let clicks = 0;
    a.doc.getElementById('send').addEventListener('click', () => clicks++);
    a.ta.addEventListener('keydown', () => a.ta.replaceWith(a.doc.createElement('textarea')), {once:true});
    a.type(a.ta, 'hello');
    a.key(a.ta, 'Enter');
    await sleep(5500);
    assert.strictEqual(clicks, 0, 'no fallback click after composer replacement');
    assert.ok(/not confirmed/.test(a.toastText()), a.toastText());
    assert.ok(!Object.keys(a.saved.dck_counts || {}).length, 'no phantom message counted');
    ok('replaced composer does not confirm or retry a send');
  }
  // A later unrelated save must retry the original failed write.
  {
    const disk = { dck_settings: {}, dck_memories: [] };
    let fail = true;
    const a = await boot({}, [], {
      get: cb => cb(JSON.parse(JSON.stringify(disk))),
      set: (o, cb, c) => {
        if (fail) { fail = false; c.runtime.lastError = {message:'temporary failure'}; cb(); delete c.runtime.lastError; return; }
        Object.assign(disk, JSON.parse(JSON.stringify(o))); if(cb) cb();
      },
    });
    a.doc.getElementById('dck-fab').click();
    [...a.drawer.querySelectorAll('[role=tab]')].find(t=>t.textContent.startsWith('Settings')).click();
    [...a.drawer.querySelectorAll('.dck-acchead')].find(h=>h.textContent.startsWith('Messages')).click();
    const toggle = label => {
      const input = a.drawer.querySelector('input[aria-label="'+label+'"]');
      assert.ok(input,label); input.click();
    };
    toggle('Next-message summary');
    await sleep(100);
    assert.ok(/Could not save/.test(a.toastText()));
    toggle('Collapse reasoning');
    await sleep(100);
    assert.strictEqual(disk.dck_settings.showSummary,false,'first edit retried');
    assert.strictEqual(disk.dck_settings.collapseThinking,true,'second edit retained');
    ok('failed write is retried before an unrelated later save');
  }
  // Drive acknowledgements explicitly: an edit during a failed write must
  // wake the drain once, and persistent failure must leave it idle for retry.
  {
    const disk = {dck_settings:{}, dck_memories:[]};
    const writes = [];
    const a = await boot({}, [], {
      get: cb => cb(JSON.parse(JSON.stringify(disk))),
      set: (obj, cb, chrome) => writes.push({obj, finish(error) {
        if (error) chrome.runtime.lastError = {message:error};
        else Object.assign(disk, JSON.parse(JSON.stringify(obj)));
        cb(); delete chrome.runtime.lastError;
      }}),
    });
    a.doc.getElementById('dck-fab').click();
    [...a.drawer.querySelectorAll('[role=tab]')].find(t => t.textContent.startsWith('Settings')).click();
    [...a.drawer.querySelectorAll('.dck-acchead')].find(h => h.textContent.startsWith('Messages')).click();
    const toggle = label => a.drawer.querySelector('input[aria-label="' + label + '"]').click();
    toggle('Next-message summary');
    await sleep(0);
    toggle('Collapse reasoning');
    assert.equal(writes.length, 1);
    writes[0].finish('offline');
    await sleep(0);
    assert.equal(writes.length, 2, 'second save retries the failed head');
    writes[1].finish('still offline');
    await sleep(0);
    assert.equal(writes.length, 2, 'persistent failure does not spin');
    assert.deepEqual(disk.dck_settings, {});
    toggle('Next-message summary');
    await sleep(0);
    assert.equal(writes.length, 3);
    assert.equal(writes[2].obj.dck_settings.showSummary, true);
    assert.equal(writes[2].obj.dck_settings.collapseThinking, true);
    writes[2].finish();
    await sleep(0);
    assert.equal(disk.dck_settings.showSummary, true);
    assert.equal(disk.dck_settings.collapseThinking, true);
    assert.equal(writes.length, 3, 'all failed edits recovered in one acknowledged write');
    ok('overlapping saves retry in order, stop on persistent failure, and recover');
  }
  {
    const disk = {dck_settings:{prompts:[{id:'p',name:'Rule',text:'short'}]}};
    const attempts = [];
    const a = await boot({}, [], {
      get: cb => cb(JSON.parse(JSON.stringify(disk))),
      set: (obj, cb, chrome) => {
        const text = obj.dck_settings.prompts[0].text;
        attempts.push(text);
        if (text.length > 8) chrome.runtime.lastError = {message:'QUOTA_BYTES'};
        else Object.assign(disk, JSON.parse(JSON.stringify(obj)));
        cb(); delete chrome.runtime.lastError;
      },
    });
    a.doc.getElementById('dck-fab').click();
    const edit = text => {
      a.drawer.querySelector('[aria-label="Edit Rule prompt"]').click();
      a.drawer.querySelector('[aria-label="Prompt text"]').value = text;
      [...a.drawer.querySelectorAll('[role=dialog] button')].find(b => b.textContent === 'Save').click();
    };
    edit('too long for this quota');
    await sleep(0);
    assert.equal(disk.dck_settings.prompts[0].text, 'short');
    edit('fits now');
    await sleep(0);
    assert.deepEqual(attempts, ['too long for this quota', 'fits now']);
    assert.equal(disk.dck_settings.prompts[0].text, 'fits now');
    ok('a corrective edit recovers from a size-dependent quota failure');
  }
  // storage that errors on load, or hands back nothing, still boots
  {
    const a = await boot({}, [], { get: (cb, c) => { c.runtime.lastError = { message: 'Extension context invalidated' }; cb(undefined); c.runtime.lastError = undefined; } });
    assert.ok(a.doc.getElementById('dck-fab'), 'the Kit still mounts with defaults');
    const b = await boot({}, [], { get: () => { throw new Error('Extension context invalidated.'); } });
    assert.ok(b.doc.getElementById('dck-fab'), 'and when the call throws');
    assert.strictEqual(Object.keys(a.saved).length + Object.keys(b.saved).length, 0, 'a failed read seeds nothing and saves nothing, so real data is never overwritten');
    ok('load failures fall back to defaults');
  }
  // corrupt stored lists do not break the drawer
  {
    const a = await boot({ prompts: [null, 5, { name: 3 }], snippets: [null, 'x', { name: 'ok', text: 't' }] }, [null, 'junk', { key: 5 }, { key: 'AI', value: 'v' }]);
    a.doc.getElementById('dck-fab').click();
    const tabs = Array.from(a.drawer.querySelectorAll('[role=tab]'));
    for (const t of tabs) { t.click(); assert.ok(a.drawer.textContent.length > 50, 'tab renders: ' + t.textContent); }
    assert.ok(Array.from(a.drawer.querySelectorAll('[role=tab]')).length >= 4);
    ok('corrupt stored prompts, snippets and notes: every tab still renders');
  }
  // two textareas (edit-message + composer): the Kit works on the composer
  {
    const html = '<div id="chat"><textarea id="editbox"></textarea></div><div id="composer"><textarea id="comp"></textarea><div role="button" id="send"><svg></svg></div></div>';
    const a = await boot({ ...hidden, showInjected: true }, [], { html });
    const w = a.w;
    const rect = (id) => (id === 'comp' ? { top: 600, bottom: 640, left: 0, right: 300, width: 300, height: 40 } : { top: 50, bottom: 90, left: 0, right: 300, width: 300, height: 40 });
    w.HTMLElement.prototype.getBoundingClientRect = function () { return this.id ? rect(this.id) : { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; };
    w.HTMLElement.prototype.getClientRects = function () { return [rect(this.id)]; };
    const comp = a.doc.getElementById('comp');
    a.type(comp, 'hello');
    a.key(comp, 'Enter'); // visible mode: first Enter inserts context into the composer
    assert.ok(comp.value.includes('Be brief'), 'context went into the composer: ' + comp.value.slice(0, 40));
    assert.strictEqual(a.doc.getElementById('editbox').value, '', 'the edit box is untouched');
    ok('with an edit-message textarea open, context still goes to the composer');
  }
  console.log('\nall hardening tests passed');
  process.exit(0);
})().catch((e) => { console.error('FAIL:', e.stack || e.message); process.exit(1); });
