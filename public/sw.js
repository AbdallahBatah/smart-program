// عامل الخدمة: يخزّن ملفات الواجهة ليفتح البرنامج بلا اتصال. لا يخزّن أي بيانات من /api أبداً.
// الشبكة أولاً دائماً (ليصل كل تحديث فور نشره)، والنسخة المخزنة عند انقطاع الاتصال فقط.
const CACHE = 'pharmacy-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      const files = await (await fetch('/api/offline/files')).json();
      await Promise.all(files.map((f) => cache.add(f).catch(() => {})));
    } catch { /* تُخزَّن الملفات لاحقاً عند طلبها */ }
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return (await cache.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await cache.match('/') : null) || Response.error();
    }
  })());
});
