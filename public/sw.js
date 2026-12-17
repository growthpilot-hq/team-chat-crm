// Team Chat: shows phone alerts and opens the chat when one is tapped.
// Nothing is cached, so the app is always the latest one.

self.addEventListener('push', (event) => {
  let alert = {};
  try {
    alert = event.data.json();
  } catch {
    // An alert must still be shown, or the phone may stop delivering them.
  }
  event.waitUntil(
    self.registration.showNotification(alert.title || 'Team Chat', {
      body: alert.body || 'New message',
      tag: alert.tag,
      renotify: Boolean(alert.tag),
      icon: '/icons/icon-192.png',
      data: { url: alert.url || '/inbox' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/inbox', self.location.origin);
  // Only ever our own pages.
  const target = url.origin === self.location.origin ? url.href : `${self.location.origin}/inbox`;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of open) {
        if ('navigate' in client) {
          const focused = await client.focus();
          await focused.navigate(target).catch(() => self.clients.openWindow(target));
          return;
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
