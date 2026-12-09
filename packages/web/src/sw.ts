// Service worker (built by vite-plugin-pwa, injectManifest). Excluded from tsc: it uses worker globals.
// Shows web pushes, opens the project's Terminal tab on tap, and caches the app shell.
const sw = self; // eslint-disable-line
// de-duplicated: Cache.addAll rejects (and the install fails) if the same URL appears twice
const ASSETS = [...new Set((self.__WB_MANIFEST || []).map((e) => (typeof e === 'string' ? e : e.url)))];
const CACHE = 'ccpocket-shell-v1';

sw.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(ASSETS.map((u) => c.add(u)))).then(() => sw.skipWaiting())); });
sw.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => sw.clients.claim())); });

sw.addEventListener('fetch', (e) => {
  const req = e.request; const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) return;
  if (req.mode === 'navigate') { e.respondWith(fetch(req).catch(() => caches.match('/index.html'))); return; }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});

sw.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'ccpocket', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const wins = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Ask each visible window whether it is unlocked and showing this project; if so it shows an in-app banner instead.
    const ask = (c) => new Promise((resolve) => {
      const ch = new MessageChannel();
      const t = setTimeout(() => resolve(false), 400);
      ch.port1.onmessage = (m) => { clearTimeout(t); resolve(!!(m.data && m.data.onScreen)); };
      c.postMessage({ type: 'push-check', projectId: d.projectId }, [ch.port2]);
    });
    const answers = d.projectId ? await Promise.all(wins.filter((c) => c.visibilityState === 'visible').map(ask)) : [];
    if (answers.some(Boolean)) return;
    await sw.registration.showNotification(d.title || 'ccpocket', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', tag: d.projectId || 'ccpocket', data: { projectId: d.projectId } });
  })());
});

sw.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const pid = e.notification.data && e.notification.data.projectId;
  const url = pid ? `/app/p/${pid}?tab=terminal` : '/app';
  e.waitUntil((async () => {
    const wins = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins[0];
    if (w) { await w.focus(); w.postMessage({ type: 'navigate', url }); return; }
    await sw.clients.openWindow(url);
  })());
});
