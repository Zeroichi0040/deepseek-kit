const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const read = f => fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const root = '/a/chat/s/alpha';
const disk = {dck_settings:{enabled:true,memoryEnabled:true,showInjected:true,defaultEnabled:false,visualsPrompt:false,askPrompt:false}};
async function boot() {
  const dom = new JSDOM('<!doctype html><body><div class="ds-message" data-message-author-role="user">Lantern uses Svelte.</div><div class="ds-message" data-message-author-role="assistant"><div class="ds-markdown"><p>Lantern frontend discussion.</p><pre><code class="language-dck-memory">{"action":"upsert","key":"lantern.frontend","value":"Lantern uses Svelte","scope":"relevant"}</code></pre></div></div><div id="composer"><textarea></textarea><button type="submit" aria-label="Send"><svg></svg></button></div></body>',{url:'https://chat.deepseek.com'+root,runScripts:'outside-only',pretendToBeVisual:true});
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
  a=await boot();
  try {
    a.drawer.querySelector('[aria-label="Local memory profile name"]').value='Auto';
    await a.click('Unlock memory profile');
    const toggle=a.drawer.querySelector('[aria-label="Automatically save memories"]');
    assert.equal(toggle.checked,false);
    toggle.click();await sleep(60);
    assert.equal(disk.dck_memory_profiles.find(p=>p.name==='Auto').autoSave,true);
    await sleep(1800);
    assert.equal(disk.dck_memory_profiles.find(p=>p.name==='Auto').notes.length,0,'historical reply never auto-saves');
    const card=a.d.querySelector('[data-dck-memory-card]');
    assert.ok(card&&card.textContent.includes('Memory proposed'));
    assert.ok(a.d.querySelector('[data-dck-memory-source]'));
    card.querySelector('button').click();await sleep(60);
    assert.equal(disk.dck_memory_profiles.find(p=>p.name==='Auto').notes[0].value,'Lantern uses Svelte');
    assert.ok(card.textContent.includes('Memory saved'));
    card.querySelector('button').click();await sleep(60);
    assert.equal(disk.dck_memory_profiles.find(p=>p.name==='Auto').notes.length,0);
    assert.ok(card.textContent.includes('undone'));
    // Send a new normal message; the host fixture clears the composer and renders the matching user message.
    a.ta.value='I prefer Python for prototyping.';
    await a.click('Insert now');
    const composer=a.d.querySelector('#composer');
    const submit=a.d.querySelector('#composer button');
    submit.addEventListener('click',()=>{
      const user=a.d.createElement('div');user.className='ds-message';user.setAttribute('data-message-author-role','user');user.textContent='I prefer Python for prototyping.';
      composer.before(user);a.ta.value='';
      const reply=a.d.createElement('div');reply.className='ds-message';reply.setAttribute('data-message-author-role','assistant');
      const md=a.d.createElement('div');md.className='ds-markdown';
      const pre=a.d.createElement('pre'),code=a.d.createElement('code');code.className='language-dck-memory';
      code.textContent=JSON.stringify({action:'upsert',key:'pref.language',value:'Prefers Python for prototyping',scope:'core'});
      pre.append(code);md.append(pre);reply.append(md);composer.before(reply);
    },{once:true});
    submit.click();
    await sleep(2700);
    const auto=disk.dck_memory_profiles.find(p=>p.name==='Auto');
    assert.equal(auto.notes.find(n=>n.key==='pref.language')?.value,'Prefers Python for prototyping','new confirmed reply auto-saves');
    const last=[...a.d.querySelectorAll('[data-dck-memory-card]')].at(-1);
    assert.ok(last.textContent.includes('saved automatically'));
    last.querySelector('button').click();await sleep(60);
    assert.equal(disk.dck_memory_profiles.find(p=>p.name==='Auto').notes.length,0);
    // A delete proposal in a later reply is still manually reviewed, even with automatic mode enabled.
    const deletion=a.d.createElement('div');deletion.className='ds-message';deletion.setAttribute('data-message-author-role','assistant');
    const md=a.d.createElement('div');md.className='ds-markdown';const pre=a.d.createElement('pre'),code=a.d.createElement('code');
    code.className='language-dck-memory';code.textContent=JSON.stringify({action:'delete',key:'pref.language'});pre.append(code);md.append(pre);deletion.append(md);composer.before(deletion);
    await sleep(1800);
    const deletionCard=[...a.d.querySelectorAll('[data-dck-memory-card]')].at(-1);
    assert.ok(deletionCard.textContent.includes('deletion proposed'));
    assert.ok([...deletionCard.querySelectorAll('button')].some(b=>b.textContent==='Approve'));
    await a.click('Lock memory profile');
    assert.equal(a.d.querySelectorAll('[data-dck-memory-card]').length,0);
    assert.equal(a.d.querySelectorAll('[data-dck-memory-source]').length,0);
  } finally {a.w.close();}
  a=await boot();
  try {
    a.drawer.querySelector('[aria-label="Local memory profile name"]').value='NewChat';
    await a.click('Unlock memory profile');
    a.drawer.querySelector('[aria-label="Automatically save memories"]').click();await sleep(60);
    const composer=a.d.querySelector('#composer');
    for(const m of a.d.querySelectorAll('.ds-message'))m.remove();
    a.w.history.pushState({},'','/');
    await sleep(600);
    a.ta.value='I like burgers.';
    await a.click('Insert now');
    const submit=a.d.querySelector('#composer button');
    submit.addEventListener('click',()=>{
      // Transition before the general counter can recognize the send. User bubble
      // does not use .ds-message and has a separate branch-label toolbar.
      a.w.history.pushState({},'','/a/chat/s/burgers');
      a.ta.value='';
      const bubble=a.d.createElement('div');bubble.className='fbb737a4';
      const text=a.d.createElement('span');text.textContent='I like burgers.';
      const tools=a.d.createElement('div');tools.setAttribute('role','toolbar');tools.textContent='2 / 2';
      bubble.append(text,tools);composer.before(bubble);
      const reply=a.d.createElement('div');reply.className='ds-message';
      const md=a.d.createElement('div');md.className='ds-markdown';
      const box=a.d.createElement('div');box.className='md-code-block';
      const head=a.d.createElement('div');const copy=a.d.createElement('button');copy.textContent='Copy';head.append(copy);
      const pre=a.d.createElement('pre'),code=a.d.createElement('code');code.className='language-dck-memory';
      code.textContent=JSON.stringify({action:'upsert',key:'preferences.food',value:'Likes burgers',scope:'core'});
      pre.append(code);box.append(head,pre);md.append(box);reply.append(md);composer.before(reply);
      // Simulate an idle host icon that the composer selector does not recognize.
      submit.remove();
    },{once:true});
    submit.click();
    await sleep(3200);
    assert.equal(disk.dck_memory_profiles.find(p=>p.name==='NewChat').notes[0]?.value,'Likes burgers','new chat with separate user bubble and unknown idle icon auto-saves');
    assert.ok(a.d.querySelector('[data-dck-memory-card]').textContent.includes('saved automatically'));
  } finally {a.w.close();}
  a=await boot();
  try {
    // Renderer hides streaming source immediately, before the periodic settlement window.
    a.drawer.querySelector('[aria-label="Local memory profile name"]').value='Renderer';
    await a.click('Unlock memory profile');
    const composer=a.d.querySelector('#composer');
    const reply=a.d.createElement('div');reply.className='ds-message';reply.setAttribute('data-message-author-role','assistant');
    const md=a.d.createElement('div');md.className='ds-markdown';
    const box=a.d.createElement('div');box.className='md-code-block';
    const head=a.d.createElement('div'),copy=a.d.createElement('button');head.append(a.d.createTextNode('dck-memory'));copy.textContent='Copy';copy.disabled=true;head.append(copy);
    const pre=a.d.createElement('pre'),code=a.d.createElement('code');code.className='language-dck-memory';
    code.textContent='{"action":';
    pre.append(code);box.append(head,pre);md.append(box);reply.append(md);composer.before(reply);
    await sleep(30);
    const card=box.nextElementSibling;
    assert.ok(box.hasAttribute('data-dck-memory-source'),'source hidden on recognition');
    assert.ok(!box.hasAttribute('data-dck-memory-open'));
    assert.ok(card.textContent.includes('Processing memory'));
    assert.equal(card.querySelectorAll('button').length,0);
    await sleep(1100);
    assert.ok(card.textContent.includes('Processing memory'),'busy invalid JSON is not an error');
    copy.disabled=false;
    await sleep(1800);
    assert.ok(card.textContent.includes('Invalid memory proposal'));
    assert.equal(disk.dck_memory_profiles.find(p=>p.name==='Renderer').notes.length,0);
    card.querySelector('button').click();
    assert.ok(box.hasAttribute('data-dck-memory-open'));
    assert.equal(card.querySelector('button').textContent,'Hide source');
    await sleep(550);
    assert.ok(box.hasAttribute('data-dck-memory-open'),'polling preserves source reveal');
    card.querySelector('button').click();
    assert.ok(!box.hasAttribute('data-dck-memory-open'));
    // A corrected block returns to processing and then to the ordinary review card.
    code.textContent=JSON.stringify({action:'upsert',key:'preferences.test',value:'Example preference',scope:'core'});
    await sleep(30);
    assert.ok(card.textContent.includes('Processing memory'));
    await sleep(1800);
    assert.ok(card.textContent.includes('Memory proposed'));
    assert.ok(!box.hasAttribute('data-dck-memory-open'));
    assert.ok([...card.querySelectorAll('button')].some(b=>b.textContent==='Approve'));
    await a.click('Lock memory profile');
    assert.ok(!box.hasAttribute('data-dck-memory-source'));
    assert.ok(!box.hasAttribute('data-dck-memory-open'));
    assert.ok(!card.isConnected);
  } finally {a.w.close();}
  console.log('Experimental memory UI passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
