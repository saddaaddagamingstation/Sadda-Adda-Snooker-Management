/* Cue Ops service worker: background staff push notifications. */
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  if (!event.data) return;
  event.waitUntil((async () => {
    let payload;
    try { payload = event.data.json(); }
    catch { payload = { title: "Cue Ops Alert", body: event.data.text() }; }

    // Avoid showing a second OS notification while the app is already visible;
    // the authenticated WebSocket handles foreground delivery.
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (windows.some((client) => client.visibilityState === "visible" && client.focused)) return;

    const title = payload.title || "Cue Ops Alert";
    const options = {
      body: payload.body || "A staff alert needs your attention.",
      icon: "/logo.webp",
      badge: "/favicon.webp",
      tag: payload.tag || payload.id || "cueops-staff-alert",
      renotify: false,
      requireInteraction: true,
      data: { url: payload.url || "/dashboard", id: payload.id || null },
    };
    await self.registration.showNotification(title, options);
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/dashboard", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && "focus" in client) {
        await client.focus();
        if ("navigate" in client && client.url !== target) await client.navigate(target);
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
