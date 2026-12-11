// Browser regression for F-05: real SVG text boxes, not just transform attributes.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const crowded = require('./fixtures/chart-qa.json')['11-crowded'];
const root = path.resolve(__dirname, '..');

async function chartAxis() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<main class="dck-vis"></main>');
    await page.addStyleTag({ path: path.join(root, 'content.css') });
    for (const file of ['lib.js', 'visuals.js', 'chart-lite.js']) {
      if (fs.existsSync(path.join(root, file))) await page.addScriptTag({ path: path.join(root, file) });
    }
    const fixtures = [
      crowded,
      { ...crowded, type: 'line', xTitle: 'Category', yTitle: 'Count' },
      { ...crowded, type: 'area', xTitle: 'Category', labels: crowded.labels.map((_, i) => 'WWWWWWWWWWWWWWWW wide ' + i) },
      { type: 'bar', labels: Array.from({length: 24}, (_, i) => 'WWWWWWWWWWWWWWWW ' + i), series: [{values: Array.from({length: 24}, (_, i) => i + 1)}] },
    ];
    for (const width of [360, 1100]) {
      for (const fixture of fixtures) {
        const results = await page.evaluate(async ({fixture, width}) => {
          const host = document.querySelector('main');
          host.style.width = width + 'px';
          const parsed = DCK_VIS.parseChartSpec(JSON.stringify(fixture));
          if (!parsed.ok) throw new Error(parsed.error);
          const results = [];
          for (const fallback of [false, ...(typeof DCK_CHART_LITE === 'undefined' ? [] : [true])]) {
            host.replaceChildren();
            const built = fallback
              ? DCK_CHART_LITE.buildChart(document, parsed.spec, {render: async () => {throw new Error('F-05 fallback test');}})
              : DCK_VIS.buildChart(document, parsed.spec);
            host.append(built.el);
            if (fallback) await built.ready;
            const svg = built.el.querySelector('svg');
            const view = svg.viewBox.baseVal;
            const inv = svg.getScreenCTM().inverse();
            const ticks = [...svg.querySelectorAll('text.dck-tick[transform]')];
            const polygons = ticks.map(t => {
              const b = t.getBBox(), m = inv.multiply(t.getScreenCTM());
              return [[b.x,b.y],[b.x+b.width,b.y],[b.x+b.width,b.y+b.height],[b.x,b.y+b.height]]
                .map(([x,y]) => new DOMPoint(x,y).matrixTransform(m));
            });
            // Separating axis theorem: bounding rectangles in the SVG's own
            // coordinate system, including their actual rotation.
            const intersects = (a,b) => ![a,b].some(poly => poly.some((p,i) => {
              const q = poly[(i+1)%poly.length], nx=q.y-p.y, ny=p.x-q.x;
              const project = r => r.map(v => v.x*nx+v.y*ny);
              const x=project(a), y=project(b);
              return Math.max(...x)<=Math.min(...y) || Math.max(...y)<=Math.min(...x);
            }));
            const overlaps = polygons.flatMap((a,i) => polygons.slice(i+1).map((b,j) => intersects(a,b) ? [i,i+j+1] : null).filter(Boolean));
            const outside = polygons.flat().some(p => p.x < -.5 || p.y < -.5 || p.x > view.width+.5 || p.y > view.height+.5);
            const title = [...svg.querySelectorAll('.dck-atitle')].find(t=>t.textContent===fixture.xTitle && !t.hasAttribute('transform'));
            const titleTop = title ? title.getBBox().y : view.height;
            results.push({fallback, engine:built.el.dataset.chartEngine, count:ticks.length, angles:ticks.map(t=>t.getAttribute('transform').split(' ')[0]),
              overlaps,outside,titleOverlap:polygons.flat().some(p=>p.y>titleTop), hits:svg.querySelectorAll('.dck-hit').length,
              fullLabels:[...svg.querySelectorAll('.dck-hit')].map(t=>t.getAttribute('data-tip').split('\n')[0])});
          }
          return results;
        }, {fixture,width});
        for (const result of results) {
          assert.equal(result.engine, result.fallback ? 'svg-fallback' : 'svg');
          assert.ok(result.count > 1, 'crowded labels remain visible');
          if (fixture.title === crowded.title && fixture.type === 'bar') assert.equal(result.count,20);
          assert.ok(result.angles.every(a=>a==='rotate(-60'), 'consistent label rotation');
          assert.deepEqual(result.overlaps, [], JSON.stringify({width,result}));
          assert.ok(!result.outside && !result.titleOverlap, JSON.stringify({width,result}));
          assert.equal(result.hits, fixture.labels.length);
          assert.deepEqual(result.fullLabels, fixture.labels);
        }
      }
    }
    console.log('ok  F-05: native/fallback rotated text boxes do not overlap or clip, full hover labels retained at 360 and 1100px');
  } finally { await browser.close(); }
}
module.exports = chartAxis;
if (require.main === module) chartAxis().catch(e => {console.error(e);process.exitCode=1;});
