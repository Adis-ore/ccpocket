// Service worker (built by vite-plugin-pwa, injectManifest). Excluded from tsc: it uses worker globals.
// Shows web pushes, opens the project's Terminal tab on tap, and caches the app shell.
const sw = self; // eslint-disable-line
const ASSETS = (self.__WB_MANIFEST || []).map((e) => (typeof e === 'string' ? e : e.url));
const CACHE = 'ccpocket-shell-v1';

sw.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => sw.skipWaiting())); });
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
    // Project on screen in a visible window: the app shows its own in-app banner instead.
    const onScreen = d.projectId && wins.some((c) => c.visibilityState === 'visible' && c.url.includes(`/app/p/${d.projectId}`));
    if (onScreen) return;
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
