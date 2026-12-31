/* Cue Ops service worker: background staff push notifications. */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  if (!event.data) return;

  event.waitUntil((async () => {
    let payload;
    try {
      payload = event.data.json();
    } catch {
      payload = { title: "Cue Ops Alert", body: event.data.text() };
    }

    // When the app tab is focused, GlobalNotifications handles the OS
    // notification through the authenticated WebSocket. If the app is merely
    // visible but not focused, show the push notification here instead.
    const windows = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });

    if (windows.some((client) =>
      client.visibilityState === "visible" && client.focused
    )) return;

    const title = payload.title || "Cue Ops Alert";

    await self.registration.showNotification(title, {
      body: payload.body || "A staff alert needs your attention.",
      icon: "/logo.webp",
      badge: "/favicon.webp",
      tag: payload.tag || payload.id || "cueops-staff-alert",
      renotify: false,
      requireInteraction: true,
      data: {
        url: payload.url || "/dashboard",
        id: payload.id || null,
      },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const target = new URL(
    event.notification.data?.url || "/dashboard",
    self.location.origin
  ).href;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });

    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && "focus" in client) {
        await client.focus();

        if ("navigate" in client && client.url !== target) {
          await client.navigate(target);
        }

        return;
      }
    }

    if (self.clients.openWindow) {
      await self.clients.openWindow(target);
    }
  })());
});