#!/usr/bin/env python3
"""Join the extension's content scripts and CSS, unchanged, into one script for the WebView."""
import json, sys
from pathlib import Path
ext, out = Path(sys.argv[1]), Path(sys.argv[2])
here = Path(__file__).resolve().parent
m = json.loads((ext / 'manifest.json').read_text())
# Fail closed: the wrapper only stands in for what the extension uses today.
extra = [k for k in ('background', 'action', 'options_ui', 'options_page', 'web_accessible_resources', 'side_panel', 'host_permissions') if k in m]
if extra or m.get('permissions') != ['storage'] or len(m['content_scripts']) != 1:
    sys.exit('manifest.json now needs more than the Android wrapper provides; update android/ first. ' + ' '.join(extra))
cs = m['content_scripts'][0]
css = '\n'.join((ext / f).read_text() for f in cs['css'])
parts = ['(function () {', (here / 'web/shim.js').read_text().replace('__VERSION__', m['version']),
         'const sheet = new CSSStyleSheet(); sheet.replaceSync(%s);' % json.dumps(css),
         'document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];']
parts += [(ext / f).read_text() for f in cs['js']]
parts.append('})();')
out.write_text('\n;\n'.join(parts))
print(m['version'])
