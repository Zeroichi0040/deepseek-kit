const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const V=require('../visuals.js');
const L=require('../chart-lite.js');
require('../dist/vega-lite/chart-runtime.js');
const fixtures=require('./fixtures/chart-qa.json');
(async()=>{
  const doc=new JSDOM('<body></body>',{pretendToBeVisual:true}).window.document;
  let nativeCalls=0;
  const original=V.buildChart;
  V.buildChart=(...a)=>{nativeCalls++;return original(...a);};
  for(const [id,f] of Object.entries(fixtures)){
    const r=V.parseChartSpec(typeof f==='string'?f:JSON.stringify(f));
    if(!r.ok){assert.ok(id.startsWith('19-')||id.startsWith('20-'));continue;}
    const c=L.buildChart(doc,r.spec);doc.body.append(c.el);
    assert.ok(await c.ready,id);
    assert.equal(c.el.dataset.chartEngine,'vega-lite',id);
    assert.ok(!/NaN|Infinity/.test(c.svg.outerHTML),id);
    assert.ok(c.resolveTip||c.svg.querySelector('[data-tip]'),id+' has custom tooltip');
    assert.ok(!V.svgToString(c.svg,c.el).includes('dck-vega-hit'));
    if(id==='22-series-collision'){
      assert.equal(new Set([...c.svg.querySelectorAll('.mark-rect.role-mark path')].map(p=>p.getAttribute('d'))).size,6);
      assert.equal([...c.svg.querySelectorAll('text')].filter(t=>t.textContent.startsWith('Same')).length,3);
    }
    if(id==='18-stress') assert.ok(c.svg.querySelectorAll('text').length<50);
    if(id==='16-tiny-pie') assert.ok([...c.svg.querySelectorAll('text')].some(t=>t.textContent.includes('<0.1%')));
    const copy=L.cloneChart(doc,r.spec,c);
    assert.equal(copy.el.dataset.chartEngine,'vega-lite');
    assert.ok(copy.resolveTip||copy.svg.querySelector('[data-tip]'));
    if(c.resolveTip) assert.equal(copy.svg.querySelectorAll('.dck-vega-hit').length,1);
    c.el.remove();
  }
  const A=require('../chart-advanced.js');
  for(const [id,fixture] of Object.entries(require('./fixtures/chart-advanced.json'))){
    const r=A.parse(JSON.stringify(fixture));assert.ok(r.ok,id);
    const chart=L.buildChart(doc,r.spec);doc.body.append(chart.el);
    assert.ok(await chart.ready,id+' compiles');
    assert.equal(chart.el.dataset.chartEngine,'vega-lite',id);
    assert.ok(chart.svg.querySelector('[data-tip]'),id+' has hover');
    assert.ok(!/NaN|Infinity/.test(chart.svg.outerHTML),id);
    const copy=L.cloneChart(doc,r.spec,chart);
    assert.ok(copy.svg.querySelector('[data-tip]'),id+' clone hover');
    assert.ok(V.svgToString(chart.svg,chart.el).includes('<svg'));
    chart.el.remove();
    const failed=L.buildChart(doc,r.spec,{render:async()=>{throw Error('test');}});
    doc.body.append(failed.el);assert.equal(await failed.ready,false);
    assert.equal(failed.el.dataset.chartEngine,'advanced-unavailable');
    assert.ok(failed.error&&!failed.svg);failed.el.remove();
    const absent=L.buildChart(doc,r.spec,null);
    assert.ok(absent.error&&!absent.svg);
  }
  assert.equal(nativeCalls,0,'successful candidate and failed advanced charts never call native renderer');
  const s=V.parseChartSpec(JSON.stringify(fixtures['01-bar'])).spec;
  const f=L.buildChart(doc,s,{render:async()=>{throw Error('test');}});doc.body.append(f.el);assert.equal(await f.ready,false);assert.equal(f.el.dataset.chartEngine,'svg-fallback');
  const absent=L.buildChart(doc,s,null);assert.equal(absent.el.dataset.chartEngine,'svg-fallback');assert.equal(nativeCalls,2);
  console.log('All exact QA fixtures compile directly with real Vega bundle; fallback and parity passed');
})().catch(e=>{console.error(e);process.exitCode=1});
