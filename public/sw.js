/* Blaze service worker — Part 21 (Notifications).
   Hand-rolled, no framework deps. Two jobs:
   1. Web Push: show the notification, open its target URL on click.
   2. A minimal fetch handler that never breaks the app: navigations go
      network-first (fresh HTML wins, network failure just propagates —
      no cache is kept, so nothing can ever serve stale Blaze pages). */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Only navigations are touched, and only to be explicit about
  // network-first. Every other request (API, assets, images) falls
  // through to the browser's default handling untouched.
  if (event.request.mode !== "navigate") return;
  event.respondWith(fetch(event.request));
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Blaze";
  const options = {
    body: data.body || "",
    icon: data.icon || "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url: data.url || "/account" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/account";
  const url = new URL(target, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url === url && "focus" in client) return client.focus();
      }
      // Reuse any open Blaze tab by navigating it, else open a new one.
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && "navigate" in client) {
          return client.navigate(url).then((c) => (c && "focus" in c ? c.focus() : c));
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});
