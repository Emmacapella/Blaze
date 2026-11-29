"use client";

import { useEffect } from "react";

// Part 21 — registers the hand-rolled service worker (public/sw.js) so
// the PWA can receive push notifications. Renders nothing and never
// alters any page's layout; registration failures (unsupported browser,
// private mode) are swallowed silently. Mounted once in the root layout.
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => { /* push is optional */ });
  }, []);
  return null;
}
