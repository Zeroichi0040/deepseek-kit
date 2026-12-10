const assert = require('node:assert/strict');
const {toLite} = require('../chart-lite.js');
const {parseChartSpec} = require('../visuals.js');
function chart(type,series,extra={}) {
  const r=parseChartSpec(JSON.stringify({type,labels:['A','B'],series,...extra}));
  assert.ok(r.ok,r.error); return toLite(r.spec);
}
const s=[{name:'one',values:[1,-2]},{name:'two',values:[3,4]}];
const group=chart('bar',s);
assert.equal(group.encoding.y.scale.zero,true);
assert.equal(group.encoding.y.stack,null);
assert.equal(group.encoding.xOffset.field,'series');
assert.equal(group.data.values.length,4);
assert.equal(chart('bar',s,{stacked:true}).encoding.y.stack,'zero');
assert.equal(chart('area',s,{stacked:true}).encoding.y.stack,'zero');
assert.equal(chart('line',[{values:[1,null,3]}]).data.values[1].y,null);
assert.equal(chart('scatter',[{points:[[1,2],[3,4]]}]).encoding.x.type,'quantitative');
assert.equal(chart('donut',[{values:[1,3]}]).data.values[1].share,.75);
assert.equal(chart('pie',[{values:[1,0]}]).data.values.length,1);
assert.equal(chart('bar',s,{labels:['A','A']}).encoding.x.sort.length,2);
assert.notEqual(chart('bar',s,{labels:['A','A']}).encoding.x.sort[0],chart('bar',s,{labels:['A','A']}).encoding.x.sort[1]);
const malicious=chart('bar',[{values:[1],name:'<script>alert(1)</script>'}],{labels:['https://example.com/x']});
assert.ok(!malicious.data.url && !malicious.encoding.href);
console.log('Vega-Lite adapter fixtures passed');
