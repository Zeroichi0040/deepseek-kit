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
    try { await view.runAsync(); return await view.toSVG(); }
    finally { view.finalize(); }
  }
};
