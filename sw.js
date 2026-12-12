/* 学习教练 PWA：壳缓存（网络优先更新），下载页单独走缓存优先（秒开），接口不缓存 */
const CACHE = 'coach-v5';
const SHELL = ['./', './index.html', './download.html', './manifest.json', './icon-192.png', './icon-512.png', './favicon.png'];

self.addEventListener('install', e => {
  // 逐个装，某一个失败不影响其它（下载页一定要进缓存）
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 下载页：先给缓存（0 等待），同时后台抓新版，下次打开自动是新的
function staleWhileRevalidate(event) {
  return (async () => {
    const req = event.request;
    const c = await caches.open(CACHE);
    const hit = await c.match(req.url, { ignoreSearch: true });
    const net = (async () => {
      let r = null;
      try { r = await fetch(req, { cache: 'reload' }); }       // 导航请求可能拒绝带 init
      catch (e) { try { r = await fetch(req); } catch (e2) { return null; } }
      if (r && r.ok) c.put(req.url, r.clone()).catch(() => {});
      return r;
    })().catch(() => null);
    if (hit) { event.waitUntil(net); return hit; }
    const r = await net;
    return r || new Response('暂时离线，连上网络再打开', {
      status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' }
    });
  })();
}

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin !== location.origin) return;              // 接口直连，不缓存
  if (/version\.json$/.test(u.pathname)) {               // 版本永远走网络
    e.respondWith(fetch(e.request, { cache: 'no-store' }).catch(() => caches.match(e.request)));
    return;
  }
  if (/\/download\.html$/.test(u.pathname)) {            // 下载页
    e.respondWith(staleWhileRevalidate(e));
    return;
  }
  e.respondWith(
    fetch(e.request)
      .then(r => {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return r;
      })
      .catch(() => caches.match(e.request).then(m => m || caches.match('./index.html')))
  );
});
