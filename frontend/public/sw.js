// Shows notifications. It keeps no copy of the app: every visit loads the current one.
self.addEventListener('push', (event) => {
  const message = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(message.title || 'ERP', {
    body: message.body || '', icon: '/icons/icon-192.png', badge: '/icons/badge.png', data: { url: message.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data.url, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(async (windows) => {
    const open = windows[0];
    if (!open) return self.clients.openWindow(url);
    await open.focus();
    return open.navigate(url).catch(() => self.clients.openWindow(url));
  }));
});

// Without this a first visit is not controlled, and an open window could not be moved.
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
