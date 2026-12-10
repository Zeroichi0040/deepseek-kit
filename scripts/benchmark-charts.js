// Renderer-only Node/JSDOM benchmark. No LLM, Chromium paint, or network.
// Run after npm ci: node scripts/benchmark-charts.js
// Experimental compiled build: npm run build:charts && node scripts/benchmark-charts.js --vega
const {performance}=require('node:perf_hooks');
const {JSDOM}=require('jsdom');
const assert=require('node:assert/strict');
const V=require('../visuals.js');
const fixtures=require('../tests/fixtures/chart-qa.json');
const vega=process.argv.includes('--vega');
const L=vega?require('../chart-lite.js'):null;
if(vega)require('../dist/vega-lite/chart-runtime.js');
const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
(async()=>{
  const doc=new JSDOM('<body><main style="--v-bg:#fff;--v-text:#222"></main></body>',{pretendToBeVisual:true}).window.document;
  const host=doc.querySelector('main');
  const results={engine:vega?'vega-lite':'svg',environment:{node:process.version,platform:process.platform,arch:process.arch},fixtures:{}};
  for(const id of ['01-bar','18-stress']){
    const runs=[];let svgBytes,exportBytes,svgNodes;
    for(let i=0;i<8;i++){
      const start=performance.now();
      const parsed=V.parseChartSpec(JSON.stringify(fixtures[id]));assert.ok(parsed.ok,parsed.error);
      const c=vega?L.buildChart(doc,parsed.spec):V.buildChart(doc,parsed.spec);
      host.append(c.el);
      if(vega)assert.ok(await c.ready,'unexpected fallback');
      runs.push(performance.now()-start);
      svgBytes=Buffer.byteLength(c.svg.outerHTML);svgNodes=c.svg.querySelectorAll('*').length;
      exportBytes=Buffer.byteLength(V.svgToString(c.svg,host));
      c.el.remove();
    }
    results.fixtures[id]={coldMs:runs[0],warmMedianMs:median(runs.slice(1)),warmRangeMs:[Math.min(...runs.slice(1)),Math.max(...runs.slice(1))],svgBytes,exportBytes,svgNodes};
  }
  console.log(JSON.stringify(results,null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
