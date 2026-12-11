// Exercise the built runtime under a strict page CSP, not a mocked Vega API.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dist=path.resolve(__dirname,'../dist/vega-lite');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage();
    const errors=[],external=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{ if(m.type()==='error') errors.push(m.text()); });
    const origin='http://kit.test';
    const allowed=['chart-runtime.js','lib.js','visuals.js','chart-advanced.js','chart-lite.js'];
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin){external.push(url.href);return route.abort();}
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'"},body:'<!doctype html><html><body><main style="--v-bg:#fff;--v-text:#222"></main>'+allowed.map(f=>'<script src="/'+f+'"></script>').join('')+'</body></html>'});
      const file=url.pathname.slice(1);
      if(!allowed.includes(file))return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(dist,file))});
    });
    await page.goto(origin+'/');
    const advancedFixtures=require('./fixtures/chart-advanced.json');
    const result=await page.evaluate(async(advancedFixtures)=>{
      const host=document.querySelector('main');
      const fixtures=[
        {type:'bar',labels:['Jan','Feb'],series:[{name:'One',values:[2,-3]},{name:'Two',values:[5,4]}]},
        {type:'bar',stacked:true,labels:['Jan','Feb'],series:[{name:'One',values:[-2,3]},{name:'Two',values:[5,-4]}]},
        {type:'line',labels:['A','B','C'],series:[{values:[1,null,3]}]},
        {type:'area',stacked:true,labels:['A','B'],series:[{values:[2,3]},{values:[1,4]}]},
        {type:'scatter',series:[{points:[[1,3],[2,4],[3,1]]}]},
        {type:'pie',labels:['A','B'],series:[{values:[1,3]}]},
        {type:'donut',labels:['<img src=https://outside.test/x onerror=alert(1)>'],series:[{values:[5]}]},
        {type:'bar',labels:['A','B'],series:[{name:'Same',values:[1,2]},{name:'Same',values:[3,4]},{name:'Same (1)',values:[5,6]}]},
        {type:'pie',labels:['Major','Tiny'],series:[{values:[999999,.001]}]}
      ];
      const out=[];
      let nativeCalls=0;
      const originalNative=DCK_VIS.buildChart;
      DCK_VIS.buildChart=(...args)=>{nativeCalls++;return originalNative(...args);};
      for(const fixture of fixtures){
        const parsed=DCK_VIS.parseChartSpec(JSON.stringify(fixture));
        if(!parsed.ok)throw new Error(parsed.error);
        const native=DCK_CHART_LITE.buildChart(document,parsed.spec);
        host.append(native.el);
        const success=await native.ready;
        const svg=native.el.querySelector('svg.dck-csvg');
        const hit=svg.querySelector('.dck-vega-hit');
        if(hit){const rect=hit.getBoundingClientRect();hit.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:rect.left+rect.width*.25,clientY:rect.top+5}));}
        else {const mark=svg.querySelector('[data-tip]');if(mark)mark.dispatchEvent(new PointerEvent('pointermove',{bubbles:true}));}
        const tooltip=native.el.querySelector('.dck-tip');
        const exported=DCK_VIS.svgToString(svg,host);
        out.push({type:fixture.type,success,engine:native.el.dataset.chartEngine,viewBox:svg.getAttribute('viewBox'),marks:svg.querySelectorAll('path,rect,circle').length,exported:exported.includes('<svg')&&!exported.includes('dck-vega-hit'),unsafe:!!svg.querySelector('script,image,foreignObject,a'),tooltip:tooltip.style.display==='block'&&tooltip.textContent,legend:[...svg.querySelectorAll('text')].map(t=>t.textContent),barPaths:[...svg.querySelectorAll('.mark-rect.role-mark path')].map(p=>p.getAttribute('d'))});

      }
      const advanced=[];
      for(const [id,fixture] of Object.entries(advancedFixtures)){
        const r=DCK_CHART_ADVANCED.parse(JSON.stringify(fixture));
        if(!r.ok)throw Error(r.error);
        const c=DCK_CHART_LITE.buildChart(document,r.spec);
        host.append(c.el);
        const success=await c.ready;
        const svg=c.svg;
        if(!svg)throw Error(id+' advanced render failed: '+c.error);
        const mark=svg.querySelector('[data-tip]');
        if(mark)mark.dispatchEvent(new PointerEvent('pointermove',{bubbles:true}));
        const tip=c.el.querySelector('.dck-tip');
        advanced.push({id,success,engine:c.el.dataset.chartEngine,tooltip:tip.style.display==='block'&&tip.textContent,exported:DCK_VIS.svgToString(svg,host).includes('<svg'),unsafe:!!svg.querySelector('script,image,foreignObject,a')});
        c.el.remove();
      }
      // No native render is invoked for a successful candidate. Failures
      // render exactly once; the missing runtime is explicitly marked.
      const successfulNativeCalls=nativeCalls;
      const spec=DCK_VIS.parseChartSpec(JSON.stringify(fixtures[0])).spec;
      const failed=DCK_CHART_LITE.buildChart(document,spec,{render:async()=>{throw new Error('test failure');}});
      host.append(failed.el);
      const success=await failed.ready;
      const absent=DCK_CHART_LITE.buildChart(document,spec,null);
      host.append(absent.el);
      const detached=DCK_CHART_LITE.buildChart(document,spec,{render:async()=>{throw new Error('should not render');}});
      const detachedResult=await detached.ready;
      return {out,advanced,successfulNativeCalls,nativeCalls,fallback:!success && failed.svg.isConnected && failed.el.dataset.chartEngine==='svg-fallback',absent:absent.el.dataset.chartEngine==='svg-fallback',detached:!detachedResult&&!detached.svg};
    },advancedFixtures);
    for(const x of result.advanced){assert.ok(x.success&&x.tooltip&&x.exported&&!x.unsafe,JSON.stringify(x));assert.equal(x.engine,'vega-lite');}
    assert.equal(result.advanced.length,5);
    for(const x of result.out){assert.ok(x.success,JSON.stringify(x));assert.equal(x.engine,'vega-lite');assert.ok(x.viewBox&&x.marks&&x.exported&&!x.unsafe);}
    assert.equal(result.successfulNativeCalls,0);
    assert.equal(result.nativeCalls,2);
    assert.ok(result.fallback&&result.absent&&result.detached);
    assert.ok(result.out.every(x=>x.tooltip),'all chart families have Kit hover');
    assert.match(result.out[0].tooltip,/One: 2.*Two: 5/);
    const collision=result.out[7];
    assert.equal(collision.legend.filter(l=>l.startsWith('Same')).length,3);
    assert.equal(new Set(collision.barPaths).size,6);
    assert.ok(result.out[8].legend.includes('Tiny <0.1%'));
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log('Real Vega-Lite browser rendering, strict CSP and fallback passed');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
