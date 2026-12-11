const assert=require('node:assert/strict');
const A=require('../chart-advanced.js');
const L=require('../chart-lite.js');
const fixtures=require('./fixtures/chart-advanced.json');
const parse=f=>A.parse(JSON.stringify(f));
for(const f of Object.values(fixtures)){
  const r=parse(f);assert.ok(r.ok,r.error);assert.ok(r.spec.advanced);
  const lite=L.toLite(r.spec);
  assert.ok(lite.data.values.length>0);
  assert.ok(!lite.data.url);
  assert.ok(lite.mark||lite.layer);
}
assert.deepEqual(A.histogram([0,1,2,3,4],2).map(r=>r.count),[2,3]);
assert.deepEqual(A.histogram([7,7,7],10).map(r=>r.count),[3]);
assert.equal(A.histogram([0,.1,.2,.3,.4],4).reduce((n,r)=>n+r.count,0),5);
const b=A.boxStats([{name:'A',values:[1,2,3,4,5,100]}])[0];
assert.equal(b.median,3.5);
assert.equal(b.q1,2.25);
assert.equal(b.q3,4.75);
assert.equal(b.high,5);
assert.deepEqual(b.outliers,[100]);
assert.deepEqual(parse(fixtures.band).spec.points.map(p=>p[0]),[1,2,3]);
assert.deepEqual(A.linearFit(fixtures.regression.points),[[1,3],[4,9]]);
assert.deepEqual(A.linearFit([[1e12,1],[1e12+1,3],[1e12+2,5]]),[[1e12,1],[1e12+2,5]]);
assert.deepEqual(A.linearFit([[1e-100,1e-100],[2e-100,2e-100],[3e-100,3e-100]]),[[1e-100,1e-100],[3e-100,3e-100]]);
assert.deepEqual(A.linearFit([[1,7],[2,7]]),[[1,7],[2,7]]);
assert.equal(L.toLite(parse({type:'band',points:[[1,0,2,4]]}).spec).layer[0].mark.type,'rule');
for(const f of [
  {...fixtures.heatmap,cells:[['A','B',1],['A','B',2]]},
  {...fixtures.heatmap,cells:[['A','B','2']]},
  {...fixtures.histogram,bins:41},
  {...fixtures.histogram,values:Array(501).fill(1)},
  {...fixtures.histogram,values:[null]},
  {...fixtures.boxplot,groups:[{name:'A',values:[]}]},
  {...fixtures.regression,points:[[1,2],[1,3]]},
  {...fixtures.band,points:[[1,5,2,6]]},
  {...fixtures.band,points:[[1,0,2,3],[1,1,2,3]]},
  {...fixtures.heatmap,data:{url:'https://outside.test'}},
  {...fixtures.regression,transform:[{calculate:'evil()'}]},
  {...fixtures.band,params:[{name:'evil'}]}
]) assert.equal(parse(f).ok,false,JSON.stringify(f).slice(0,100));
assert.ok(parse({type:'bar',series:[{values:[1]}]}).ok,'legacy still accepted');
console.log('Advanced chart validation, counts, quartiles and layers passed');
