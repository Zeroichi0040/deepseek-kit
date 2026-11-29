#!/usr/bin/env python3
"""Build and validate the exact installable extension archive."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
root = Path(__file__).resolve().parent.parent
manifest = json.loads((root / 'manifest.json').read_text())
files = {'manifest.json', 'README.md', 'LICENSE'}
for entry in manifest.get('content_scripts', []):
    files.update(entry.get('js', []))
    files.update(entry.get('css', []))
# Fail closed if a new manifest resource category needs packaging support.
for key in ('background', 'icons', 'action', 'options_page', 'options_ui', 'web_accessible_resources', 'side_panel', 'devtools_page', 'declarative_net_request', 'chrome_url_overrides', 'sandbox', 'default_locale'):
    if key in manifest:
        raise SystemExit('Update packaging to handle manifest key: ' + key)
for name in files:
    path = root / name
    if not path.is_file() or not path.resolve().is_relative_to(root):
        raise SystemExit('Missing or unsafe package file: ' + name)
base = 'DeepSeek-Kit-' + manifest['version']
(root / 'dist').mkdir(exist_ok=True)
archive = root / 'dist' / (base + '.zip')
with ZipFile(archive, 'w', ZIP_DEFLATED) as z:
    for name in sorted(files):
        z.write(root / name, base + '/' + name)
with ZipFile(archive) as z:
    assert set(z.namelist()) == {base + '/' + name for name in files}
    assert z.testzip() is None
    for name in files:
        assert z.read(base + '/' + name) == (root / name).read_bytes()
print(archive)
