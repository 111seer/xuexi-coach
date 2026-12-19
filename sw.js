/* 学习教练 PWA：第一次加载时把应用缓存下来；之后同源资源优先读缓存，重开秒进。
   2026-12-19：AI 检索支持本地答案记忆、选文缓存和 API 前缀缓存计量。
   注意：升级静态资源时，把改动的文件加入 FORCE（会强制重新拉取），
   或更换 CACHE 名称让旧缓存整体失效，避免用户一直用旧文件。 */
const CACHE = 'coach-v6';
const SCOPE = new URL('./', self.registration.scope);
const INDEX = new URL('index.html', SCOPE).href;
// 这些文件每次 SW 升级都重新取最新，其余文件复用已有缓存，避免重复下载
const FORCE = ['index.html','bili.js','download.html'];
// 下面这些是网页版实际会用到的文件（不含安卓安装包、单文件网页版、调试页和已移除的看网课脚本）
const ASSETS = [
  'loading.js',
  "apple-touch-icon.png",
  "band.js",
  "bili.js",
  "cards.js",
  "cards_ai.js",
  "download.html",
  "faqauto.js",
  "faqcard.js",
  "faqdata.js",
  "faqdeep.js",
  "faqfix.js",
  "faqgroup.js",
  "faqmore.js",
  "faqover.js",
  "faquni.js",
  "favicon.png",
  "findsrc.js",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable.png",
  "index.html",
  "kb_checklist.js",
  "kbcard.js",
  "kbdata.js",
  "kbsec.js",
  "kbsolve.js",
  "kbtext.js",
  "kbuni.js",
  "kbuniidx.js",
  "manifest.json",
  "manifest.webmanifest",
  "misdata.js",
  "plan_detail.js",
  "planmap.js",
  "plantext.js",
  "qr.png",
  "quotes.js",
  "splash-1170x2532.png",
  "splash-1179x2556.png",
  "splash-1290x2796.png",
  "splash-750x1334.png",
  "splash-828x1792.png",
  "static/card_qq.webp",
  "static/card_wechat.webp",
  "static/contact_qq.jpg",
  "static/contact_wechat.jpg",
  "static/pay_alipay.jpg",
  "static/pay_wechat.webp",
  "static/qr_android.png",
  "static/qr_pay_alipay.png",
  "static/qr_pay_wechat.png",
  "static/qr_web.png",
  "static/support.png",
  "static/support_alipay.png",
  "subj.js",
  "unimap.js",
  "version.json"
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    const fresh = new Set(FORCE.map(u => new URL(u, SCOPE).href));
    const queue = ASSETS.slice();
    async function one(rel) {
      const url = new URL(rel, SCOPE).href;
      let hit = null;
      try { hit = await c.match(url); } catch(e) {}
      if (hit && !hit.ok) hit = null;
      if (hit && !fresh.has(url)) return;
      try {
        const r = await fetch(url, {cache: fresh.has(url) ? 'reload' : 'default'});
        if (r && r.ok) { await c.put(url, r.clone()); return; }
      } catch(e) {}
      // 取不到新文件时保留旧缓存；离线升级不应让旧版立刻失效
    }
    // 限制并发，避免首次安装抢占网页自身的加载带宽
    const workers = new Array(4).fill(0).map(async () => {
      while (queue.length) await one(queue.shift());
    });
    await Promise.all(workers);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function cacheFirst(req) {
  const c = await caches.open(CACHE);
  let hit = await c.match(req);
  if (hit && !hit.ok) hit = null;
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r && r.ok) c.put(req, r.clone()).catch(() => {});
    return r;
  } catch(e) {
    const fb = await c.match(req, {ignoreSearch: true});
    if (fb) return fb;
    throw e;
  }
}

async function indexResponse() {
  const c = await caches.open(CACHE);
  let hit = await c.match(INDEX);
  if (hit && !hit.ok) hit = null;
  if (hit) return hit;
  const r = await fetch(INDEX, {cache: 'no-store'});
  if (r && r.ok) c.put(INDEX, r.clone()).catch(() => {});
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== SCOPE.origin) return;              // API 直连不缓存
  if (u.pathname.indexOf(SCOPE.pathname + 'api/') === 0) return;
  if (u.pathname.indexOf(SCOPE.pathname + 'download/') === 0) return;  // 安卓包/单文件网页版不走缓存
  if (/version\.json$/.test(u.pathname)) {            // 版本检查永远先走网络
    e.respondWith(fetch(req, {cache:'no-store'}).catch(() => caches.match(req)));
    return;
  }
  if (req.mode === 'navigate') {
    // 首页入口直接返回缓存的 index；其他页面（如 download.html）同样优先缓存
    if (u.pathname === SCOPE.pathname || u.pathname === SCOPE.pathname + 'index.html') {
      e.respondWith(indexResponse().catch(() => caches.match(INDEX)));
    } else {
      e.respondWith(cacheFirst(req));
    }
    return;
  }
  e.respondWith(cacheFirst(req));
});
