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
    const allowed=['chart-runtime.js','lib.js','visuals.js','chart-lite.js'];
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin){external.push(url.href);return route.abort();}
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'"},body:'<!doctype html><html><body><main style="--v-bg:#fff;--v-text:#222"></main>'+allowed.map(f=>'<script src="/'+f+'"></script>').join('')+'</body></html>'});
      const file=url.pathname.slice(1);
      if(!allowed.includes(file))return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(dist,file))});
    });
    await page.goto(origin+'/');
    const result=await page.evaluate(async()=>{
      const host=document.querySelector('main');
      const fixtures=[
        {type:'bar',labels:['Jan','Feb'],series:[{name:'One',values:[2,-3]},{name:'Two',values:[5,4]}]},
        {type:'bar',stacked:true,labels:['Jan','Feb'],series:[{name:'One',values:[-2,3]},{name:'Two',values:[5,-4]}]},
        {type:'line',labels:['A','B','C'],series:[{values:[1,null,3]}]},
        {type:'area',stacked:true,labels:['A','B'],series:[{values:[2,3]},{values:[1,4]}]},
        {type:'scatter',series:[{points:[[1,3],[2,4],[3,1]]}]},
        {type:'pie',labels:['A','B'],series:[{values:[1,3]}]},
        {type:'donut',labels:['<img src=https://outside.test/x onerror=alert(1)>'],series:[{values:[5]}]}
      ];
      const out=[];
      for(const fixture of fixtures){
        const parsed=DCK_VIS.parseChartSpec(JSON.stringify(fixture));
        if(!parsed.ok)throw new Error(parsed.error);
        const native=DCK_VIS.buildChart(document,parsed.spec);
        host.append(native.el);
        const success=await DCK_CHART_LITE.upgrade(native,parsed.spec);
        const svg=native.el.querySelector('svg.dck-csvg');
        out.push({type:fixture.type,success,engine:native.el.dataset.chartEngine,viewBox:svg.getAttribute('viewBox'),marks:svg.querySelectorAll('path,rect,circle').length,exported:DCK_VIS.svgToString(svg,host).includes('<svg'),unsafe:!!svg.querySelector('script,image,foreignObject,a')});
      }
      // A renderer failure must leave the existing SVG and controls intact.
      const native=DCK_VIS.buildChart(document,DCK_VIS.parseChartSpec(JSON.stringify(fixtures[0])).spec);
      host.append(native.el);
      const original=DCK_VEGA_RUNTIME.render;
      DCK_VEGA_RUNTIME.render=async()=>{throw new Error('test failure');};
      const success=await DCK_CHART_LITE.upgrade(native,DCK_VIS.parseChartSpec(JSON.stringify(fixtures[0])).spec);
      DCK_VEGA_RUNTIME.render=original;
      return {out,fallback:!success && native.svg.isConnected && native.el.dataset.chartEngine==='svg-fallback'};
    });
    for(const x of result.out){assert.ok(x.success,JSON.stringify(x));assert.equal(x.engine,'vega-lite');assert.ok(x.viewBox&&x.marks&&x.exported&&!x.unsafe);}
    assert.ok(result.fallback);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log('Real Vega-Lite browser rendering, strict CSP and fallback passed');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
