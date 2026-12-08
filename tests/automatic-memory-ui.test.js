const {JSDOM}=require('jsdom');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const disk={dck_settings:{enabled:true,memoryEnabled:true,showInjected:true,defaultEnabled:false,visualsPrompt:false,askPrompt:false,followupSuggestions:false},dck_memories:[{id:'manual',key:'identity',value:'Sample user',importance:'first',category:'General',enabled:true}]};
async function boot(options={}){
  const dom=new JSDOM('<!doctype html><body><div id="composer"><textarea></textarea><button type="submit" aria-label="Send"><svg></svg></button></div></body>',{url:'https://chat.deepseek.com/a/chat/s/test',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;let tail=Promise.resolve();
  // Disconnect observers before JSDOM destroys its document; queued mutation callbacks
  // must not execute against an already closed window.
  const observers=[], NativeObserver=w.MutationObserver;
  w.MutationObserver=class extends NativeObserver { constructor(fn){super(fn);observers.push(this);} };
  const close=()=>{for(const observer of observers)observer.disconnect();w.close();};
  Object.defineProperty(w.navigator,'locks',{value:{request:(name,fn)=>{const r=tail.then(fn);tail=r.catch(()=>{});return r;}}});
  w.chrome={runtime:{getManifest:()=>({version:'0.22.0'})},storage:{local:{get:(keys,cb)=>cb(JSON.parse(JSON.stringify(disk))),set:(o,cb)=>{if(options.failMemoryWrite&&Object.prototype.hasOwnProperty.call(o,'dck_memory_reviewed')){options.failMemoryWrite=false;w.chrome.runtime.lastError={message:'simulated memory storage failure'};if(cb)cb();delete w.chrome.runtime.lastError;return;}Object.assign(disk,JSON.parse(JSON.stringify(o)));if(cb)cb();}}}};
  w.confirm=()=>true;
  for(const f of ['lib.js','site.js','tables.js','visuals.js','markdown.js','ask.js','content.js'])w.eval(read(f));
  await sleep(70);
  const d=w.document,drawer=d.querySelector('#dck-drawer'),composer=d.querySelector('#composer');
  [...drawer.querySelectorAll('[role=tab]')].find(n=>n.textContent.startsWith('Memory')).click();
  const toggle=async label=>{const b=drawer.querySelector('[aria-label="'+label+'"]');assert.ok(b,label);b.click();await sleep(80);};
  const btn=async label=>{const b=[...drawer.querySelectorAll('button')].find(n=>n.textContent.trim()===label||n.getAttribute('aria-label')===label);assert.ok(b,label);b.click();await sleep(80);};
  const reply=raw=>{
    const msg=d.createElement('div');msg.className='ds-message';msg.setAttribute('data-message-author-role','assistant');
    const md=d.createElement('div');md.className='ds-markdown';const box=d.createElement('div');box.className='md-code-block';
    const pre=d.createElement('pre'),code=d.createElement('code');code.className='language-dck-memory';code.textContent=raw;pre.append(code);box.append(pre);md.append(box);msg.append(md);composer.before(msg);return {box,code,msg};
  };
  return {w,d,drawer,composer,toggle,btn,reply,close,ta:composer.querySelector('textarea')};
}
(async()=>{
  let a=await boot();
  try{
    assert.ok(a.drawer.textContent.includes('Use memory'));
    assert.ok(!a.drawer.textContent.includes('Unlock memory profile'));
    assert.ok(a.drawer.querySelector('[aria-label="Automatically save memories"]'));
    assert.ok(!a.drawer.querySelector('[aria-label="Automatic memory"]'));
    const first=a.reply('{"action":');
    await sleep(50);
    assert.ok(first.box.hasAttribute('data-dck-memory-source'));
    assert.ok(first.box.nextElementSibling.textContent.includes('Processing memory'));
    first.code.textContent=JSON.stringify({action:'upsert',key:'preferences.food',value:'Likes burgers',scope:'core'});
    await sleep(1800);
    const card=first.box.nextElementSibling;
    assert.ok(card.textContent.includes('Memory proposed'));
    [...card.querySelectorAll('button')].find(b=>b.textContent==='Approve').click();await sleep(100);
    assert.equal(disk.dck_memories.length,2);
    assert.equal(disk.dck_memories[1].value,'Likes burgers');
    assert.ok(a.drawer.textContent.includes('Food'));
    assert.ok(card.textContent.includes('Memory saved'));
    [...card.querySelectorAll('button')].find(b=>b.textContent==='Undo').click();await sleep(100);
    assert.equal(disk.dck_memories.length,1);
    assert.equal(disk.dck_memories[0].id,'manual');
    await a.toggle('Automatically save memories');
    assert.equal(disk.dck_settings.memoryAutoSave,true);
    // Auto-save after new, confirmed send; an old block must not be replayed.
    a.ta.value='I prefer Python for prototyping.';
    await a.btn('Insert now');
    assert.ok(a.ta.value.includes('Instructions (Automatic memory):'));
    const send=a.composer.querySelector('button');
    send.addEventListener('click',()=>{
      const user=a.d.createElement('div');user.className='fbb737a4';user.textContent='I prefer Python for prototyping.';a.composer.before(user);a.ta.value='';
      a.reply(JSON.stringify({action:'upsert',key:'preferences.language',value:'Prefers Python for prototyping',scope:'core'}));
    },{once:true});
    send.click();await sleep(3200);
    assert.equal(disk.dck_memories.find(n=>n.key==='preferences.language')?.value,'Prefers Python for prototyping');
    assert.ok([...a.d.querySelectorAll('[data-dck-memory-card]')].some(n=>n.textContent.includes('saved automatically')));
    // A historical valid proposal is still manual even with auto-save on.
    const old=a.reply(JSON.stringify({action:'upsert',key:'other.preference',value:'Not a new send',scope:'core'}));
    await sleep(1800);
    assert.ok(old.box.nextElementSibling.textContent.includes('Memory proposed'));
    assert.equal(disk.dck_memories.some(n=>n.key==='other.preference'),false);
    const bad=a.reply('{"action":"unknown"}');await sleep(1800);
    assert.ok(bad.box.nextElementSibling.textContent.includes('Invalid memory proposal'));
    bad.box.nextElementSibling.querySelector('button').click();
    assert.ok(bad.box.hasAttribute('data-dck-memory-open'));
    await a.toggle('Use memory');
    assert.equal(a.d.querySelectorAll('[data-dck-memory-card]').length,0);
    assert.equal(a.d.querySelectorAll('[data-dck-memory-source]').length,0);
    assert.equal(disk.dck_memories.length,2,'disabling extraction preserves notes');
  }finally{a.close();}
  a=await boot();
  try{
    assert.equal(a.drawer.querySelector('[aria-label="Use memory"]').checked,false);
    a.ta.value='Write a hello world';await a.btn('Insert now');
    assert.ok(!a.ta.value.includes('Prefers Python for prototyping'));
    await a.toggle('Use memory');await a.btn('Insert now');
    assert.ok(a.ta.value.includes('Prefers Python for prototyping'));
    assert.ok(a.ta.value.includes('Instructions (Automatic memory):'));
  }finally{a.close();}
  // Grouped arrays: bulk approve, independent undo, bulk dismiss, malformed and conflicting batches.
  a=await boot();
  try{
    const batch=[{action:'upsert',title:'Coffee order',value:'Test: espresso'},{action:'upsert',title:'Desk plant',value:'Test: Gerald'},{action:'upsert',title:'Debug ritual',value:'Test: two test runs'},{action:'upsert',title:'Weekend hobby',value:'Test: keyboard repair'}];
    const button=(card,name)=>{const b=[...card.querySelectorAll('button')].find(x=>x.textContent===name);assert.ok(b,name);return b;};
    const group=a.reply(JSON.stringify(batch));
    await sleep(1800);
    const card=group.box.nextElementSibling;
    assert.ok(card.textContent.includes('4 memory proposals'));
    assert.equal(card.querySelectorAll('.dck-memory-batch-row').length,4);
    assert.ok(group.box.hasAttribute('data-dck-memory-source'));
    button(card,'Approve all').click();await sleep(120);
    assert.ok(batch.every(p=>disk.dck_memories.some(n=>n.key===p.title)));
    assert.equal(card.querySelectorAll('button').length,4);
    button(card.querySelectorAll('.dck-memory-batch-row')[1],'Undo').click();await sleep(120);
    assert.ok(!disk.dck_memories.some(n=>n.key==='Desk plant'));
    assert.ok(disk.dck_memories.some(n=>n.key==='Coffee order'));
    const dismiss=a.reply(JSON.stringify([{...batch[0],title:'Dismiss A'},{...batch[1],title:'Dismiss B'}]));
    await sleep(1800);button(dismiss.box.nextElementSibling,'Dismiss all').click();await sleep(120);
    assert.ok(!disk.dck_memories.some(n=>n.key.startsWith('Dismiss')));
    const invalid=a.reply(JSON.stringify([batch[0],{action:'invalid'}]));
    const conflict=a.reply(JSON.stringify([{...batch[0],title:'Conflict'},{...batch[1],title:'conflict'}]));
    await sleep(1800);
    assert.ok(invalid.box.nextElementSibling.textContent.includes('Invalid memory proposal'));
    assert.ok(conflict.box.nextElementSibling.textContent.includes('Conflicting operations'));
    assert.ok(![...conflict.box.nextElementSibling.querySelectorAll('button')].some(x=>x.textContent.startsWith('Approve')));
    // Multiple separate blocks in a confirmed reply, with a manual note protected.
    const send=a.composer.querySelector('button');
    a.ta.value='Here are multiple new test memories';
    await a.btn('Insert now');
    send.addEventListener('click',()=>{
      const user=a.d.createElement('div');user.className='fbb737a4';user.textContent='Here are multiple new test memories';a.composer.before(user);a.ta.value='';
      const first=a.reply(JSON.stringify([{action:'upsert',title:'Auto A',value:'Test A'},{action:'upsert',title:'Auto B',value:'Test B'}]));
      const second=a.reply(JSON.stringify({action:'upsert',title:'Auto C',value:'Test C'}));
      const protectedNote=a.reply(JSON.stringify({action:'upsert',id:'manual',value:'Should require approval'}));
      first.msg.firstElementChild.append(second.box,protectedNote.box);second.msg.remove();protectedNote.msg.remove();
    },{once:true});
    send.click();await sleep(3300);
    for(const title of ['Auto A','Auto B','Auto C'])assert.ok(disk.dck_memories.some(n=>n.key===title),title+' auto-saved');
    assert.equal(disk.dck_memories.find(n=>n.id==='manual').value,'Sample user');
    assert.ok([...a.d.querySelectorAll('[data-dck-memory-card]')].some(n=>n.textContent.includes('Should require approval')&&n.textContent.includes('Approve')));
    assert.ok([...a.d.querySelectorAll('[data-dck-memory-card]')].some(n=>n.textContent.includes('saved automatically')));
  }finally{a.close();}
  // A failed automatic write must neither save the note nor mark its proposal reviewed.
  // The same card must remain available for explicit approval.
  const options={failMemoryWrite:true};
  a=await boot(options);
  try{
    const before=JSON.stringify(disk.dck_memory_reviewed||[]);
    const send=a.composer.querySelector('button');
    a.ta.value='Remember a new retry test';
    await a.btn('Insert now');
    let proposal;
    send.addEventListener('click',()=>{
      const user=a.d.createElement('div');user.className='fbb737a4';user.textContent='Remember a new retry test';a.composer.before(user);a.ta.value='';
      proposal=a.reply(JSON.stringify({action:'upsert',title:'Retry test note',value:'Storage failure regression'}));
    },{once:true});
    send.click();await sleep(3300);
    assert.equal(options.failMemoryWrite,false,'automatic save attempted');
    assert.ok(!disk.dck_memories.some(n=>n.key==='Retry test note'));
    assert.equal(JSON.stringify(disk.dck_memory_reviewed||[]),before);
    const card=proposal.box.nextElementSibling;
    assert.ok(!card.textContent.includes('saved automatically'));
    const approve=[...card.querySelectorAll('button')].find(b=>b.textContent==='Approve');
    assert.ok(approve,'failed proposal remains reviewable');
    approve.click();await sleep(120);
    assert.ok(disk.dck_memories.some(n=>n.key==='Retry test note'),'manual retry succeeds');
  }finally{a.close();}
  console.log('Automatic memory UI passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
