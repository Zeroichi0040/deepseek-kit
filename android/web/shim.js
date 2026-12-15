// Stands in for the few extension APIs DeepSeek Kit uses, inside the Android WebView.
if (window.__dckApp) return;
window.__dckApp = true;

// chrome.storage.local, kept in its own IndexedDB so a site logout that clears localStorage leaves it alone.
let dbp = null, lastError = null;
const db = () => dbp || (dbp = new Promise((ok, no) => {
  const r = indexedDB.open('dck-app-store', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { dbp = null; no(r.error); };
}));
function run(mode, body, cb, fallback) {
  const fail = (e) => { lastError = { message: String((e && e.message) || e) }; try { cb && cb(fallback); } finally { lastError = null; } };
  db().then((d) => {
    const tx = d.transaction('kv', mode);
    const out = body(tx.objectStore('kv'));
    tx.oncomplete = () => cb && cb(out);
    tx.onabort = () => fail(tx.error);
  }).catch(fail);
}
const chrome = {
  runtime: { get lastError() { return lastError; }, getManifest: () => ({ version: '__VERSION__' }) },
  storage: { local: {
    get(keys, cb) {
      run('readonly', (s) => {
        const out = {};
        [].concat(keys).forEach((k) => { const q = s.get(k); q.onsuccess = () => { if (q.result !== undefined) out[k] = q.result; }; });
        return out;
      }, cb, {});
    },
    set(obj, cb) {
      const copy = JSON.parse(JSON.stringify(obj));
      run('readwrite', (s) => { Object.keys(copy).forEach((k) => s.put(copy[k], k)); }, cb);
    },
  } },
};

// Downloads: WebView cannot save blob: links itself, so hand the bytes to the app over a private message port.
let port = null;
window.addEventListener('message', (e) => { if (e.data === 'dck-port' && e.ports && e.ports[0]) port = e.ports[0]; });
const blobs = new Map();
const makeURL = URL.createObjectURL.bind(URL);
URL.createObjectURL = (obj) => { const u = makeURL(obj); if (obj instanceof Blob) { blobs.set(u, obj); setTimeout(() => blobs.delete(u), 60000); } return u; };
function save(a) {
  const blob = a.hasAttribute('download') && blobs.get(a.href);
  if (!blob || !port) return false;
  const name = a.getAttribute('download') || 'download';
  const r = new FileReader();
  r.onload = () => port.postMessage(JSON.stringify({ name, type: blob.type.split(';')[0], data: String(r.result).split(',')[1] || '' }));
  r.readAsDataURL(blob);
  return true;
}
document.addEventListener('click', (e) => {
  const a = e.target instanceof Element && e.target.closest('a[download]');
  if (a && save(a)) e.preventDefault();
}, true);
const nativeClick = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () { if (!this.isConnected && save(this)) return; nativeClick.call(this); };
