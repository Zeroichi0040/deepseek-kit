import {build} from 'esbuild';
import {readFile,writeFile,copyFile,mkdir,rm} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(here,'../..');
const dist=join(root,'dist','vega-lite');
const manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
// Dist identity is deliberately different from the source checkout and stable main.
manifest.name='DeepSeek Kit (Vega-Lite)';
manifest.version='0.25.1.2';
manifest.version_name='0.25.1.2 experimental (Vega-Lite)';
const paths=new Set(manifest.content_scripts.flatMap(s=>[...(s.js||[]),...(s.css||[])]));
await rm(dist,{recursive:true,force:true});
await mkdir(dist,{recursive:true});
for(const p of paths) { await mkdir(dirname(join(dist,p)),{recursive:true}); await copyFile(join(root,p),join(dist,p)); }
await build({entryPoints:[join(here,'entry.mjs')],outfile:join(dist,'chart-runtime.js'),bundle:true,format:'iife',platform:'browser',target:'chrome105',minify:true,legalComments:'linked'});
for (const script of manifest.content_scripts) if (script.js?.includes('chart-lite.js')) script.js.unshift('chart-runtime.js');
await writeFile(join(dist,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log('Load unpacked:',dist);
