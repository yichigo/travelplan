/* 手机版离线：页面和代码联网时取最新的、顺手存一份，没网时用存的；看过的地图瓦片存下来，没信号也能看 */
const SHELL = 'tp-shell-v1', TILES = 'tp-tiles-v1', MAX_TILES = 4000;
const FILES = ['./', 'index.html', 'app.webmanifest', 'css/app.css', 'vendor/leaflet.css', 'vendor/leaflet.js', 'vendor/suncalc.js', 'vendor/Sortable.min.js', 'vendor/qrcode.js',
  'js/util.js', 'js/engine.js', 'js/services.js', 'js/sync.js', 'js/share.js', 'js/io.js', 'js/sample.js', 'js/map.js', 'js/ui.js', 'js/app.js', 'js/sheet.js', 'icons/192.png', 'icons/180.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== TILES).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));

// 自己的页面和代码：先上网取（3 秒等不到就用存的）
const shell = async (req) => {
  const c = await caches.open(SHELL);
  const net = fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; });
  try { return await Promise.race([net, timeout(3000)]); }
  catch (e) {
    const hit = await c.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await c.match('index.html') : null);
    if (hit) { net.catch(() => {}); return hit; }
    return net;
  }
};

// 地图瓦片、字体：有存的就用存的
let puts = 0;
const tile = async (req) => {
  const c = await caches.open(TILES);
  const hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok || r.type === 'opaque') {
    await c.put(req, r.clone());
    if (++puts % 200 === 0) trim(c);
  }
  return r;
};
const trim = async (c) => {
  const ks = await c.keys();
  for (let i = 0; i < ks.length - MAX_TILES; i++) await c.delete(ks[i]);
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === location.origin) { if (!u.pathname.endsWith('sw.js')) e.respondWith(shell(req)); return; }
  if (/arcgisonline\.com$/.test(u.hostname) || /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) e.respondWith(tile(req));
  // 算路、搜索、GitHub 这些都直接上网
});
