/* Bounded data-only advanced charts. No model-provided Vega grammar or expressions. */
(function () {
  'use strict';
  const V = typeof module !== 'undefined' && module.exports ? require('./visuals.js') : globalThis.DCK_VIS;
  const LIB = typeof module !== 'undefined' && module.exports ? require('./lib.js') : globalThis.DCK_LIB;
  const TYPES = ['heatmap','histogram','boxplot','regression','band'];
  const LIMIT = 500, MAX_CHARS = 256*1024;
  const number = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v)<=1e100 && (v===0 || Math.abs(v)>=1e-100);
  const label = v => typeof v === 'string' && v.trim() && v.length <= 200;
  const array = (v,min=1,max=LIMIT) => Array.isArray(v) && v.length>=min && v.length<=max;
  const exact = (v,keys) => v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).every(k=>keys.includes(k));
  const fmt = (v,unit='') => Math.abs(v)>=1e15
    ? String(v)+(unit?(/^[%$]/.test(unit)?unit:' '+unit):'')
    : V.fullNum(v,unit);

  // Center and scale both coordinates before computing covariance. Vega's
  // uncentered regression transform loses variance at large offsets and
  // treats tiny-but-nonzero variance as zero. Only the two fitted endpoints
  // are needed for a linear trend; observations remain unchanged.
  function linearFit(points){
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    const xmin=Math.min(...xs),xmax=Math.max(...xs), ymin=Math.min(...ys),ymax=Math.max(...ys);
    const dx=xmax-xmin,dy=ymax-ymin;
    const x=xs.map(v=>(v-xmin)/dx),y=ys.map(v=>dy?(v-ymin)/dy:0);
    const n=x.length,mx=x.reduce((a,b)=>a+b,0)/n,my=y.reduce((a,b)=>a+b,0)/n;
    let xx=0,xy=0;
    for(let i=0;i<n;i++){xx+=(x[i]-mx)**2;xy+=(x[i]-mx)*(y[i]-my);}
    const slope=xy/xx;
    return [[xmin,ymin+(my-slope*mx)*dy],[xmax,ymin+(my+slope*(1-mx))*dy]];
  }
  function parse(text) {
    const legacy=V.parseChartSpec(text);
    if (legacy.ok || typeof text !== 'string' || text.length>MAX_CHARS || !legacy.error.startsWith('Unknown chart type')) return legacy;
    let obj;
    try { obj=LIB.looseJson(text,true); } catch (_) { return legacy; }
    if (!obj || typeof obj.type!=='string' || !TYPES.includes(obj.type.toLowerCase())) return legacy;
    const type=obj.type.toLowerCase();
    const fail=error=>({ok:false,error:'Invalid '+type+' chart: '+error});
    const extra={heatmap:['cells'],histogram:['values','bins'],boxplot:['groups'],regression:['points'],band:['points']}[type];
    if (!exact(obj,['type','title','subtitle','xTitle','yTitle','unit',...extra])) return fail('unsupported field');
    for (const key of ['title','subtitle','xTitle','yTitle','unit']) if (obj[key]!==undefined && (typeof obj[key]!=='string'||obj[key].length>200)) return fail(key+' must be a short string');
    const spec={type,advanced:true,title:obj.title||'',subtitle:obj.subtitle||'',xTitle:obj.xTitle||'',yTitle:obj.yTitle||'',unit:obj.unit||'',series:[],labels:[]};
    if(type==='heatmap'){
      if(!array(obj.cells)||!obj.cells.every(p=>array(p,3,3)&&label(p[0])&&label(p[1])&&number(p[2])))return fail('cells must be [x label, y label, value] triples (max 500)');
      const seen=new Set();
      for(const p of obj.cells){const k=JSON.stringify(p.slice(0,2));if(seen.has(k))return fail('duplicate cell');seen.add(k);}
      if(new Set(obj.cells.map(p=>p[0])).size>30||new Set(obj.cells.map(p=>p[1])).size>30)return fail('max 30 categories per axis');
      spec.cells=obj.cells.map(p=>p.slice());
    }else if(type==='histogram'){
      if(!array(obj.values)||!obj.values.every(number))return fail('values must be finite numbers (max 500)');
      if(obj.bins!==undefined&&(!Number.isInteger(obj.bins)||obj.bins<1||obj.bins>40))return fail('bins must be an integer from 1 to 40');
      spec.values=obj.values.slice();spec.bins=obj.bins||Math.min(20,Math.ceil(Math.sqrt(obj.values.length)));
    }else if(type==='boxplot'){
      if(!array(obj.groups,1,12)||!obj.groups.every(g=>exact(g,['name','values'])&&label(g.name)&&array(g.values)&&g.values.every(number)))return fail('groups require name and numeric values (max 12 groups, 500 values each)');
      if(obj.groups.reduce((n,g)=>n+g.values.length,0)>LIMIT)return fail('max 500 total values');
      spec.groups=obj.groups.map(g=>({name:g.name,values:g.values.slice()}));
    }else if(type==='regression'){
      if(!array(obj.points,2)||!obj.points.every(p=>array(p,2,2)&&p.every(number)))return fail('points must be numeric [x,y] pairs (2–500)');
      if(new Set(obj.points.map(p=>p[0])).size<2)return fail('regression requires distinct x values');
      spec.points=obj.points.map(p=>p.slice());
    }else{
      if(!array(obj.points)||!obj.points.every(p=>array(p,4,4)&&p.every(number)&&p[1]<=p[2]&&p[2]<=p[3]))return fail('points must be [x,lower,value,upper] with lower ≤ value ≤ upper');
      if(new Set(obj.points.map(p=>p[0])).size!==obj.points.length)return fail('duplicate x values');
      spec.points=obj.points.map(p=>p.slice()).sort((a,b)=>a[0]-b[0]);
    }
    if(!spec.subtitle && type==='regression') spec.subtitle='Points: observations · Line: least-squares fit';
    if(!spec.subtitle && type==='band') spec.subtitle='Line: value · Shading: supplied range';
    return {ok:true,spec};
  }
  function quantile(sorted,p){
    const i=(sorted.length-1)*p,lo=Math.floor(i),hi=Math.ceil(i);
    return sorted[lo]+(sorted[hi]-sorted[lo])*(i-lo);
  }
  function histogram(values,bins){
    let lo=Math.min(...values),hi=Math.max(...values);
    if(lo===hi){const pad=Math.abs(lo)*0.05||0.5;lo-=pad;hi+=pad;bins=1;}
    const step=(hi-lo)/bins;
    // Floating-point precision can make multiple requested bins indistinguishable.
    if(!Number.isFinite(step)||step<=0||lo+step===lo||hi-step===hi)bins=1;
    const width=(hi-lo)/bins;
    const rows=Array.from({length:bins},(_,i)=>({start:lo+i*width,end:i===bins-1?hi:lo+(i+1)*width,count:0}));
    // Compare against the displayed edges rather than rounding a quotient.
    values.forEach(v=>{
      let i=0;
      while(i<rows.length-1 && v>=rows[i].end)i++;
      rows[i].count++;
    });
    return rows.map((r,i)=>({...r,tip:'['+fmt(r.start)+', '+fmt(r.end)+(i===bins-1?']':')')+'\nCount: '+r.count}));
  }
  function boxStats(groups,unit=''){
    const names=V.uniqueNames(groups.map(g=>g.name));
    return groups.map((g,i)=>{
      const v=g.values.slice().sort((a,b)=>a-b),q1=quantile(v,.25),median=quantile(v,.5),q3=quantile(v,.75),iqr=q3-q1;
      const inside=v.filter(x=>x>=q1-1.5*iqr&&x<=q3+1.5*iqr);
      const low=inside.length?inside[0]:v[0],high=inside.length?inside[inside.length-1]:v[v.length-1];
      return {group:names[i],q1,median,q3,low,high,outliers:v.filter(x=>x<low||x>high),tip:names[i]+'\nN: '+v.length+'\nLower whisker: '+fmt(low,unit)+'\nQ1: '+fmt(q1,unit)+'\nMedian: '+fmt(median,unit)+'\nQ3: '+fmt(q3,unit)+'\nUpper whisker: '+fmt(high,unit)};
    });
  }
  function toLite(s,theme={}){
    const fg=theme.text||'#202124',muted=theme.muted||'#666',grid=theme.grid||'#ddd',accent=theme.colors?.[0]||'#4d6bfe';
    const base={width:560,height:270,padding:10,background:theme.bg||'#fff',config:{view:{stroke:null},font:'sans-serif',axis:{labelColor:muted,titleColor:fg,gridColor:grid,domainColor:grid,tickColor:grid,labelLimit:140},legend:{labelColor:fg,titleColor:fg},text:{color:fg}}};
    const numericalAxis=values=>{
      if(!values.length)return {};
      const lo=Math.min(...values),hi=Math.max(...values),mag=Math.max(Math.abs(lo),Math.abs(hi));
      if(mag>=1e9 || (mag>0 && mag<1e-3)){
        const span=hi-lo;
        // Extra significant digits keep nearby ticks distinguishable even
        // on a large offset. Fewer ticks and wider limits avoid clipping.
        const precision=span>0?Math.min(16,Math.max(2,Math.ceil(Math.log10(mag)-Math.log10(span/5))+1)):6;
        return {format:'.'+precision+'~e',tickCount:5,labelLimit:200,labelOverlap:true};
      }
      return {tickCount:6,labelOverlap:true};
    };
    const q=(field,title=null,zero=false,values=[])=>({field,type:'quantitative',title,scale:{zero},axis:numericalAxis(values)});
    const cat=(field,title,sort)=>({field,type:'ordinal',title:title||null,sort,axis:{labelOverlap:true,labelAngle:0}});
    const desc={field:'tip',type:'nominal'};
    const xTitle=s.xTitle||null,yTitle=s.yTitle||s.unit||null;
    if(s.type==='heatmap'){
      const rows=s.cells.map(([x,y,value])=>({x,y,value,tip:x+' / '+y+'\n'+fmt(value,s.unit)}));
      return {...base,data:{values:rows},mark:{type:'rect',stroke:theme.bg||'#fff',strokeWidth:1},encoding:{
        x:cat('x',xTitle,[...new Set(rows.map(r=>r.x))]),y:cat('y',s.yTitle,[...new Set(rows.map(r=>r.y))]),
        color:{field:'value',type:'quantitative',title:s.unit||'Value',legend:(()=>{const {format}=numericalAxis(rows.map(r=>r.value));return format?{format,tickCount:5}:{};})(),scale:{scheme:rows.some(r=>r.value<0)&&rows.some(r=>r.value>0)?'redblue':'blues',...(rows.some(r=>r.value<0)&&rows.some(r=>r.value>0)?{domainMid:0}:{})}},description:desc
      }};
    }
    if(s.type==='histogram'){
      const rows=histogram(s.values,s.bins);
      return {...base,data:{values:rows},mark:{type:'bar',color:accent},encoding:{
        x:{...q('start',xTitle||s.unit||'Value',false,rows.flatMap(r=>[r.start,r.end])),bin:'binned'},x2:{field:'end'},y:{...q('count',s.yTitle||'Count',true),axis:{tickMinStep:1,tickCount:6}},description:desc
      }};
    }
    if(s.type==='boxplot'){
      const rows=boxStats(s.groups,s.unit),sort=rows.map(r=>r.group);
      const x=cat('group',xTitle,sort);
      const y=field=>q(field,yTitle,false,s.groups.flatMap(g=>g.values));
      const layer=(mark,encoding,data)=>({...(data?{data:{values:data}}:{}),mark,encoding:{x,...encoding,description:desc}});
      const outliers=rows.flatMap(r=>r.outliers.map(v=>({group:r.group,outlier:v,tip:r.group+'\nOutlier: '+fmt(v,s.unit)})));
      return {...base,data:{values:rows},layer:[
        layer({type:'rule',color:muted},{y:y('low'),y2:{field:'high'}}),
        layer({type:'bar',size:32,color:accent,opacity:.65},{y:y('q1'),y2:{field:'q3'}}),
        layer({type:'tick',color:fg,size:32,thickness:2},{y:y('median')}),
        layer({type:'tick',color:muted,size:18},{y:y('low')}),
        layer({type:'tick',color:muted,size:18},{y:y('high')}),
        ...(outliers.length?[layer({type:'point',filled:true,color:accent,size:45},{y:y('outlier')},outliers)]:[])
      ]};
    }
    if(s.type==='regression'){
      const rows=s.points.map(([x,y])=>({x,y,tip:'Observation\nx: '+fmt(x)+'\ny: '+fmt(y,s.unit)}));
      const endpoints=linearFit(s.points);
      const tip='Least-squares fit\n'+endpoints.map(([x,y])=>fmt(x)+' → '+fmt(y,s.unit)).join('\n');
      const fit=endpoints.map(([x,y])=>({x,y,tip}));
      const enc={x:q('x',xTitle||'X',false,rows.map(r=>r.x)),y:q('y',yTitle||'Y',false,[...rows,...fit].map(r=>r.y))};
      return {...base,data:{values:rows},layer:[
        {data:{values:fit},mark:{type:'line',color:theme.colors?.[1]||'#e49b42',strokeWidth:2.5},encoding:{...enc,description:desc}},
        {mark:{type:'point',filled:true,color:accent,size:60,opacity:.8},encoding:{...enc,description:desc}}
      ]};
    }
    const rows=s.points.map(([x,lower,value,upper])=>({x,lower,value,upper,tip:'x: '+fmt(x)+'\nLower: '+fmt(lower,s.unit)+'\nValue: '+fmt(value,s.unit)+'\nUpper: '+fmt(upper,s.unit)}));
    const x=q('x',xTitle||'X',false,rows.map(r=>r.x));
    const y=field=>q(field,yTitle,false,rows.flatMap(r=>[r.lower,r.value,r.upper]));
    return {...base,data:{values:rows},layer:[
      {mark:rows.length===1?{type:'rule',color:accent,strokeWidth:3}:{type:'area',color:accent,opacity:.2},encoding:{x,y:y('lower'),y2:{field:'upper'},...(rows.length===1?{description:desc}:{})}},
      {mark:{type:'line',color:accent,strokeWidth:2.5},encoding:{x,y:y('value')}},
      {mark:{type:'point',color:accent,filled:true,size:55},encoding:{x,y:y('value'),description:desc}}
    ]};
  }
  const api={parse,toLite,histogram,boxStats,linearFit,TYPES};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else globalThis.DCK_CHART_ADVANCED=api;
})();
