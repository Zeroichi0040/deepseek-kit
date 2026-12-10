import * as vega from 'vega';
import {compile} from 'vega-lite';
import {expressionInterpreter} from 'vega-interpreter';

globalThis.DCK_VEGA_RUNTIME = {
  async render(spec) {
    const compiled = compile(spec).spec;
    const loader = vega.loader();
    // A generated chart must never fetch external data or images.
    const deny = async () => { throw new Error('External chart resources are disabled'); };
    loader.load = deny;
    loader.sanitize = deny;
    const view = new vega.View(vega.parse(compiled,null,{ast:true}),{
      renderer:'none',expr:expressionInterpreter,loader
    });
    try {
      await view.runAsync();
      const domain = spec.encoding?.x?.scale?.domain;
      const x = Array.isArray(domain) ? view.scale('x') : null;
      const positions = Array.isArray(domain) && typeof x === 'function'
        ? domain.map(id => x(id) + (typeof x.bandwidth === 'function' ? x.bandwidth()/2 : 0)) : null;
      return {svg:await view.toSVG(),positions,width:view.width(),height:view.height()};
    }
    finally { view.finalize(); }
  }
};
