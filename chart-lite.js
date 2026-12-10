/* Experimental Vega-Lite adapter. Only normalized Kit data enters the compiler. */
(function () {
  'use strict';
  const palette = ['#4d6bfe','#f59e0b','#22b07d','#e5589a','#9b6bff','#2bb5c8'];
  function toLite(spec, theme = {}) {
    const rows = [];
    const scatter = spec.type === 'scatter';
    const arc = spec.type === 'pie' || spec.type === 'donut';
    const seriesNames = spec.series.map((s, i) => spec.series.filter(t => t.name === s.name).length > 1 ? s.name + ' (' + (i + 1) + ')' : s.name);
    // Use separate stable categories for repeated labels so no data points merge.
    const seen = new Set();
    const labels = spec.labels.map((label, i) => {
      let key = label;
      while (seen.has(key)) key += ' (' + (i + 1) + ')';
      seen.add(key); return key;
    });
    spec.series.forEach((s, si) => {
      if (scatter) s.points.forEach(([x,y]) => rows.push({x,y,series:seriesNames[si]}));
      else s.values.forEach((y,i) => rows.push({category:labels[i],index:i,y,series:seriesNames[si]}));
    });
    const colors = theme.colors || palette;
    const range = (n) => Array.from({length:n}, (_, i) => colors[i % colors.length]);
    const foreground = theme.text || '#202124', muted = theme.muted || '#666', grid = theme.grid || '#ddd';
    const color = {field:'series',type:'nominal',sort:seriesNames,scale:{domain:seriesNames,range:range(seriesNames.length)},legend:seriesNames.length > 1 ? {title:null,orient:'bottom'} : null};
    const y = {field:'y',type:'quantitative',title:spec.yTitle || spec.unit || null,scale:{zero:spec.type === 'bar' || spec.type === 'area'}};
    const tipY = {field:'y',type:'quantitative',title:spec.yTitle || spec.unit || 'Value'};
    const base = {
      width:560,height:250,padding:10,background:theme.bg || '#fff',
      data:{values:rows},
      config:{view:{stroke:null},font:'sans-serif',axis:{labelColor:muted,titleColor:foreground,gridColor:grid,domainColor:grid,tickColor:grid,labelLimit:140},legend:{labelColor:foreground,titleColor:foreground,labelLimit:160},title:{color:foreground},text:{color:foreground}}
    };
    if (arc) {
      const total = rows.reduce((sum,r) => sum + (r.y > 0 ? r.y : 0),0);
      base.data.values = rows.filter(r => r.y > 0).map(r => ({...r,share:r.y/total}));
      return {...base,width:400,height:250,mark:{type:'arc',innerRadius:spec.type === 'donut' ? 62 : 0},encoding:{
        theta:{field:'y',type:'quantitative',stack:true},
        color:{field:'category',type:'nominal',sort:labels,scale:{domain:labels,range:range(labels.length)},legend:{title:null,orient:'bottom',columns:3}},
        order:{field:'index',type:'quantitative'},
        tooltip:[{field:'category',title:'Category'},tipY,{field:'share',type:'quantitative',format:'.1%',title:'Share'}]
      }};
    }
    if (scatter) return {...base,mark:{type:'point',filled:true,opacity:0.8,size:55},encoding:{
      x:{field:'x',type:'quantitative',title:spec.xTitle || null,scale:{zero:false}},y,color,
      tooltip:[{field:'series',title:'Series'},{field:'x',type:'quantitative',title:spec.xTitle || 'X'},tipY]
    }};
    const x = {field:'category',type:'ordinal',sort:labels,title:spec.xTitle || null,axis:{labelOverlap:true,labelAngle:labels.length > 8 ? -35 : 0}};
    const enc = {x,y,color,tooltip:[{field:'category',title:spec.xTitle || 'Category'},{field:'series',title:'Series'},tipY]};
    if (spec.type === 'bar' || spec.type === 'area') y.stack = spec.stacked ? 'zero' : null;
    if (spec.type === 'bar' && !spec.stacked && spec.series.length > 1) enc.xOffset = {field:'series',sort:seriesNames};
    if (spec.type !== 'bar') enc.order = {field:'index',type:'quantitative'};
    const mark = spec.type === 'bar' ? {type:'bar',cornerRadiusEnd:2} :
      spec.type === 'line' ? {type:'line',point:labels.length <= 40,strokeWidth:2.5,invalid:'break-paths-show-domains'} :
      {type:'area',opacity:spec.stacked ? 0.9 : 0.35,line:true,invalid:'break-paths-show-domains'};
    return {...base,mark,encoding:enc};
  }

  function themeOf(el) {
    const css = el.ownerDocument.defaultView.getComputedStyle(el);
    const val = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    return {text:val('--v-text','#202124'),muted:val('--v-muted','#666'),grid:val('--v-grid','#ddd'),bg:val('--v-bg','#fff'),colors:palette.map((p,i)=>val('--v-c'+(i+1),p))};
  }

  // Static SVG output keeps existing card sizing and export paths. Do not insert
  // arbitrary model-generated HTML, Vega expressions, URLs or full Vega specs.
  function importSvg(doc, source, title) {
    const parsed = new doc.defaultView.DOMParser().parseFromString(source,'image/svg+xml');
    const root = parsed.documentElement;
    if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('Invalid chart SVG');
    const allowed = new Set(['svg','g','path','rect','circle','ellipse','line','polyline','polygon','text','tspan','title','desc','defs','clipPath','linearGradient','radialGradient','stop']);
    for (const node of [root,...root.querySelectorAll('*')]) {
      if (!allowed.has(node.localName) || node.namespaceURI !== root.namespaceURI) throw new Error('Unexpected chart SVG element');
      for (const attr of Array.from(node.attributes)) {
        if (/^on/i.test(attr.name) || /^(?:.*:)?href$/i.test(attr.name) || /url\s*\(\s*['"]?(?!#)/i.test(attr.value) || attr.name === 'style') {
          // Vega may output harmless style attributes; never carry CSS or links over.
          node.removeAttribute(attr.name);
        }
      }
      if (node !== root && node.hasAttribute('aria-label') && /^(path|rect|circle|ellipse|line|polygon)$/.test(node.localName)) {
        const tip = parsed.createElementNS(root.namespaceURI,'title');
        tip.textContent = node.getAttribute('aria-label'); node.appendChild(tip);
      }
    }
    const w = Number(root.getAttribute('width')), h = Number(root.getAttribute('height'));
    if (!root.hasAttribute('viewBox')) {
      if (!(w > 0 && h > 0 && w <= 10000 && h <= 10000)) throw new Error('Invalid chart size');
      root.setAttribute('viewBox','0 0 '+w+' '+h);
    }
    root.removeAttribute('width'); root.removeAttribute('height');
    root.setAttribute('class','dck-csvg dck-vega-svg');
    root.setAttribute('role','img'); root.setAttribute('aria-label',title || 'Chart');
    return doc.importNode(root,true);
  }

  function upgrade(native, spec) {
    const runtime = globalThis.DCK_VEGA_RUNTIME;
    if (!runtime) return Promise.resolve(false);
    // Keep the working native card until a complete Vega SVG is available.
    return Promise.resolve().then(async () => {
      if (!native.el.isConnected) return false;
      const svgText = await runtime.render(toLite(spec,themeOf(native.el)));
      if (!native.el.isConnected) return false;
      const svg = importSvg(native.el.ownerDocument,svgText,spec.title);
      native.svg.replaceWith(svg);
      const legend = native.el.querySelector('.dck-legend');
      if (legend) legend.remove();
      native.el.dataset.chartEngine = 'vega-lite';
      return true;
    }).catch(() => { native.el.dataset.chartEngine = 'svg-fallback'; return false; });
  }

  const api = {toLite,importSvg,upgrade};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.DCK_CHART_LITE = api;
})();
