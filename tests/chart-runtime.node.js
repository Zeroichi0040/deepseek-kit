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
  // Numerical edge cases must be correct in the actual compiled SVG,
  // not merely finite paths or valid JSON.
  const cases=[
    {type:'regression',points:[[1e12,1],[1e12+1,3],[1e12+2,5]]},
    {type:'regression',points:[[1e-100,1e-100],[2e-100,2e-100],[3e-100,3e-100]]},
    {type:'regression',points:[[-1e100,-1e100],[0,0],[1e100,1e100]]}
  ];
  for(const f of cases){
    const r=A.parse(JSON.stringify(f));assert.ok(r.ok);
    const c=L.buildChart(doc,r.spec);doc.body.append(c.el);assert.ok(await c.ready);
    assert.equal(c.svg.querySelector('.mark-line.role-mark path').getAttribute('d'),'M0,270L560,0');
    assert.match(c.svg.querySelector('.mark-line.role-mark path').getAttribute('data-tip'),/Least-squares fit/);
    for(const g of c.svg.querySelectorAll('.role-axis-label')){
      const labels=[...g.querySelectorAll('text')].map(t=>t.textContent);
      assert.equal(new Set(labels).size,labels.length,'axis labels remain distinguishable');
    }
    c.el.remove();
  }
  for(const f of [
    {type:'heatmap',cells:[['A','x',1e-100],['B','x',2e-100],['C','x',3e-100]]},
    {type:'histogram',values:[1e-100,2e-100,3e-100],bins:3},
    {type:'band',points:[[1,0,2,4]]}
  ]){
    const c=L.buildChart(doc,A.parse(JSON.stringify(f)).spec);doc.body.append(c.el);assert.ok(await c.ready);
    if(f.type==='band')assert.equal(c.svg.querySelector('.mark-rule.role-mark line').getAttribute('y2'),'-270');
    else {
      const labels=[...c.svg.querySelectorAll(f.type==='heatmap'?'.role-legend-label text':'.role-axis-label text')].map(t=>t.textContent);
      assert.ok(labels.some(t=>t.includes('e-100')),'tiny labels use scientific notation');
      assert.equal(new Set(labels).size,labels.length);
    }
    c.el.remove();
  }
  assert.equal(nativeCalls,0,'successful candidate and failed advanced charts never call native renderer');
  const s=V.parseChartSpec(JSON.stringify(fixtures['01-bar'])).spec;
  const f=L.buildChart(doc,s,{render:async()=>{throw Error('test');}});doc.body.append(f.el);assert.equal(await f.ready,false);assert.equal(f.el.dataset.chartEngine,'svg-fallback');
  const absent=L.buildChart(doc,s,null);assert.equal(absent.el.dataset.chartEngine,'svg-fallback');assert.equal(nativeCalls,2);
  console.log('All exact QA fixtures compile directly with real Vega bundle; fallback and parity passed');
})().catch(e=>{console.error(e);process.exitCode=1});
