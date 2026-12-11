// Compiled extension integration: actual chart cards, full-size and file downloads.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const fixtures=require('./fixtures/chart-advanced.json');
const ext=path.resolve(__dirname,'../dist/vega-lite');
const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const fence=spec=>'<div class="md-code-block"><div class="md-code-block-banner-wrap"><span>chart</span></div><pre>'+esc(JSON.stringify(spec))+'</pre></div>';
(async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dck-advanced-'));
  const ctx=await chromium.launchPersistentContext(profile,{headless:false,acceptDownloads:true,viewport:{width:1100,height:900},args:['--headless=new','--disable-extensions-except='+ext,'--load-extension='+ext,'--no-sandbox']});
  try{
    const page=await ctx.newPage();
    const errors=[],external=[];
    page.on('pageerror',e=>errors.push(e.message));
    await ctx.route('**/*',r=>{
      if(new URL(r.request().url()).hostname!=='chat.deepseek.com'){external.push(r.request().url());return r.abort();}
      const light=r.request().url().includes('/light');
      const body=Object.entries(fixtures).map(([id,f])=>fence({...f,title:id,xTitle:'Horizontal',yTitle:'Vertical'})).join('');
      return r.fulfill({contentType:'text/html',body:'<body style="background:'+ (light?'#fff;color:#111':'#151517;color:#eee')+';margin:0"><main style="width:700px;padding:20px">'+body+'</main><textarea></textarea><div role="button" aria-label="Send"><svg></svg></div></body>'});
    });
    for(const mode of ['dark','light']){
      await page.goto('https://chat.deepseek.com/a/chat/s/'+mode);
      await page.waitForFunction(()=>document.querySelectorAll('.dck-vis [data-chart-engine="vega-lite"]').length===5);
      for(const id of Object.keys(fixtures)){
        const card=page.locator('.dck-vis').filter({has:page.locator('.dck-ctitle',{hasText:id})});
        assert.equal(await card.getAttribute('data-theme'),mode);
        const svg=card.locator('svg.dck-vega-svg');
        assert.ok(await svg.locator('.role-mark [data-tip]').count()>0,id+' actual hit marks');
        assert.ok(await svg.locator('text').count()>0);
        await card.getByText('Full size',{exact:true}).click();
        const full=page.locator('.dck-visfull');
        assert.equal(await full.locator('[data-chart-engine]').getAttribute('data-chart-engine'),'vega-lite');
        assert.ok(await full.locator('.role-mark [data-tip]').count()>0);
        await full.getByText('Close',{exact:true}).click();
        for(const kind of ['SVG','PNG']){
          const [download]=await Promise.all([page.waitForEvent('download'),card.getByText(kind,{exact:true}).click()]);
          const local=path.join(profile,id+'-'+mode+'.'+kind.toLowerCase());
          await download.saveAs(local);
          const bytes=fs.readFileSync(local);
          if(kind==='SVG'){
            const text=bytes.toString('utf8');assert.ok(text.startsWith('<svg')&&!/NaN|Infinity/.test(text));
            assert.match(text,/role-mark/);
          }else{
            assert.equal(bytes.subarray(1,4).toString(),'PNG');
            assert.ok(bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0&&bytes.length>500);
          }
        }
        console.log('ok advanced card, full size, SVG, PNG: '+mode+' '+id);
      }
    }
    assert.deepEqual(errors,[]);
    // Browser startup/site requests are not part of this assertion; the
    // runtime network restriction is independently tested under strict CSP.
  }finally{await ctx.close();fs.rmSync(profile,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
