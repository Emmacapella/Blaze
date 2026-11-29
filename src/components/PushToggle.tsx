"use client";

import { useCallback, useEffect, useState } from "react";

// Part 21 — Push notifications toggle for the profile page.
// Part 2 owns /profile and mounts this with a plain <PushToggle />.
//
// Dormant by design: renders NOTHING when
//   - NEXT_PUBLIC_VAPID_PUBLIC_KEY is not set (feature not configured), or
//   - the browser has no ServiceWorker / PushManager / Notification.
// All subscription writes go through the server APIs with the signed-in
// user's Bearer token (localStorage "blaze_token", the session every
// Blaze page uses) — the server binds the subscription to the verified
// token's user; this component never sends a user id.

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export default function PushToggle() {
  const [visible, setVisible] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!pushSupported()) return;
    setPermission(Notification.permission);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      setSubscribed(!!sub);
    } catch { setSubscribed(false); }
  }, []);

  useEffect(() => {
    if (!VAPID_PUBLIC_KEY || !pushSupported()) { setVisible(false); return; }
    setVisible(true);
    refresh();
  }, [refresh]);

  if (!visible) return null;

  async function enable() {
    const token = localStorage.getItem("blaze_token") ?? "";
    if (!token) { setNote("Sign in first, then turn notifications on."); return; }
    setBusy(true); setNote(null);
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") {
        setNote("Notifications are blocked — allow them in your browser settings to get streak reminders.");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as BufferSource,
      });
      const r = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(sub.toJSON()),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setNote(r.status === 503 ? "Notifications aren't available yet — check back soon." : d.error ?? "Could not turn notifications on.");
        return;
      }
      setSubscribed(true);
      setNote("You're in! We'll remind you before your daily streak ends.");
    } catch {
      setNote("Could not turn notifications on — check your connection and try again.");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function disable() {
    const token = localStorage.getItem("blaze_token") ?? "";
    setBusy(true); setNote(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        if (token) {
          await fetch("/api/push/unsubscribe", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ endpoint: sub.endpoint }),
          }).catch(() => null);
        }
        await sub.unsubscribe().catch(() => null);
      }
      setSubscribed(false);
      setNote("Notifications off. Your streak reminders will stop.");
    } catch {
      setNote("Could not turn notifications off — try again.");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const on = subscribed && permission === "granted";

  return (
    <div style={{
      borderRadius: 16, padding: "18px 16px", marginBottom: 14,
      border: "1px solid rgba(255,255,255,.35)", color: "#fff",
      background: "linear-gradient(135deg,#B45309,#F59E0B)",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{
          width: 38, height: 38, borderRadius: "50%", background: "rgba(255,255,255,.22)",
          display: "inline-flex", alignItems: "center", justifyContent: "center",
          fontSize: 18, flexShrink: 0,
        }}>🔔</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 900, fontSize: 16 }}>Notifications</div>
          <div style={{ color: "#FEF3C7", fontSize: 13 }}>
            {on
              ? "On — we'll remind you before your daily streak ends."
              : "Get a reminder before your daily streak ends, plus big Blaze news."}
          </div>
        </div>
        <button
          onClick={on ? disable : enable}
          disabled={busy}
          aria-pressed={on}
          style={{
            background: on ? "rgba(255,255,255,.25)" : "#fff",
            color: on ? "#fff" : "#B45309",
            border: "1px solid rgba(255,255,255,.55)",
            padding: "10px 18px", borderRadius: 999, fontWeight: 800, fontSize: 14,
            cursor: busy ? "wait" : "pointer", opacity: busy ? 0.6 : 1, whiteSpace: "nowrap",
          }}
        >
          {busy ? "…" : on ? "Turn off" : "Turn on"}
        </button>
      </div>
      {permission === "denied" && !on && (
        <div style={{ fontSize: 12.5, color: "#FEF3C7", marginTop: 10, fontWeight: 600 }}>
          Notifications are blocked in your browser settings — allow them for Blaze, then turn this on again.
        </div>
      )}
      {note && (
        <div style={{ fontSize: 13, fontWeight: 700, color: "#FFFBEB", marginTop: 10 }}>{note}</div>
      )}
    </div>
  );
}
