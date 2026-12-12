/**
 * Actionable PWA & Push Notification Service Worker
 * Enables PWA installation, native Web Share Target, and background push notifications
 */

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Let the browser handle network requests naturally
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  try {
    const payload = event.data.json();
    const title = payload.title || 'ApplyTrack Alert';
    const options = {
      body: payload.body || 'You have a new update on your job application.',
      icon: '/branding/applytrack-192.png',
      badge: '/branding/applytrack-badge-96.png',
      tag: payload.tag || 'applytrack-alert',
      data: { url: payload.url || '/' }
    };
    event.waitUntil(self.registration.showNotification(title, options));
  } catch (err) {
    console.error('Error handling push event:', err);
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target = new URL('/', self.location.origin);
  try {
    const requested = new URL(event.notification.data?.url || '/', self.location.origin);
    if (requested.origin === self.location.origin) target = requested;
  } catch { /* Fall back to the workspace. */ }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      const existing = clientList.find(client => client.url === target.href);
      if (existing) {
        return existing.focus();
      }
      return self.clients.openWindow(target.href);
    })
  );
});
