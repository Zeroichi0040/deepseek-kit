const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const read = f => fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const root = '/a/chat/s/alpha';
const disk = {dck_settings:{enabled:true,memoryEnabled:true,showInjected:true,defaultEnabled:false,visualsPrompt:false,askPrompt:false}};
async function boot() {
  const dom = new JSDOM('<!doctype html><body><div class="ds-message" data-message-author-role="user">Lantern uses Svelte.</div><div class="ds-message" data-message-author-role="assistant"><div class="ds-markdown"><p>Lantern frontend discussion.</p><pre><code class="language-dck-memory">{"action":"upsert","key":"lantern.frontend","value":"Lantern uses Svelte","scope":"relevant"}</code></pre></div></div><div id="composer"><textarea></textarea></div></body>',{url:'https://chat.deepseek.com'+root,runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;
  Object.defineProperty(w.navigator,'locks',{value:{request:async(name,fn)=>fn()}});
  w.chrome={runtime:{getManifest:()=>({version:'0.22.0'})},storage:{local:{get:(keys,cb)=>cb(Object.fromEntries(keys.filter(k=>k in disk).map(k=>[k,disk[k]]))),set:(o,cb)=>{Object.assign(disk,JSON.parse(JSON.stringify(o)));if(cb)cb();}}}};
  w.confirm=()=>true;
  for (const file of ['lib.js','site.js','visuals.js','markdown.js','ask.js','content.js']) w.eval(read(file));
  await sleep(40);
  const d=w.document, drawer=d.querySelector('#dck-drawer');
  const btn=label=>{const b=[...drawer.querySelectorAll('button')].find(n=>n.textContent.trim()===label||n.getAttribute('aria-label')===label);assert.ok(b,'Missing '+label);return b;};
  const click=async label=>{btn(label).click();await sleep(40);};
  [...drawer.querySelectorAll('[role=tab]')].find(n=>n.textContent.startsWith('Memory')).click();
  return {w,d,drawer,click,ta:d.querySelector('#composer textarea')};
}
(async()=>{
  let a=await boot();
  try {
    assert.equal(disk.dck_memory_profiles,undefined,'nothing stored before opt-in');
    a.drawer.querySelector('[aria-label="Local memory profile name"]').value='Personal';
    await a.click('Unlock memory profile');
    assert.equal(disk.dck_memory_profiles[0].notes.length,0);
    await a.click('Review proposals');
    assert.equal(disk.dck_memory_profiles[0].notes.length,0,'review is not approval');
    await a.click('Approve');
    assert.equal(disk.dck_memory_profiles[0].notes[0].value,'Lantern uses Svelte');
    await a.click('Archive visible messages');
    assert.equal(disk.dck_memory_profiles[0].archive.length,2);
    assert.ok(!disk.dck_memory_profiles[0].archive.some(x=>x.value.includes('dck-memory')));
    a.w.history.pushState({},'','/a/chat/s/beta');
    a.ta.value='What frontend does Lantern use?';
    await a.click('Insert now');
    assert.ok(a.ta.value.includes('Instructions (Experimental memory):'));
    assert.ok(a.ta.value.includes('Lantern uses Svelte'));
    await a.click('Lock memory profile');
    assert.equal(a.ta.value,'What frontend does Lantern use?','locking clears prepared experimental context');
    assert.ok(!a.drawer.textContent.includes('Profile: Personal'));
  } finally {a.w.close();}
  a=await boot();
  try {
    assert.ok(a.drawer.textContent.includes('Unlock memory profile'),'reload starts locked');
    a.drawer.querySelector('[aria-label="Local memory profile name"]').value='Other';
    await a.click('Unlock memory profile');
    a.ta.value='What frontend does Lantern use?';
    await a.click('Insert now');
    assert.ok(!a.ta.value.includes('Lantern uses Svelte'),'another profile does not recall the first profile');
    await a.click('Delete profile');
    assert.equal(disk.dck_memory_profiles.length,1);
  } finally {a.w.close();}
  console.log('Experimental memory UI passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
