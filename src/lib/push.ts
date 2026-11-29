import webpush from "web-push";
import type { SupabaseClient } from "@supabase/supabase-js";

// Part 21 — Web Push sending helper (server only, never import client-side).
//
// VAPID keys come ONLY from the environment — never hardcoded, never
// committed:
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY — public key (also used by the browser
//                                  subscribe call in PushToggle)
//   VAPID_PUBLIC_KEY             — optional server-side override of the
//                                  public key; falls back to the
//                                  NEXT_PUBLIC_ value above
//   VAPID_PRIVATE_KEY            — private key (server only)
//   VAPID_SUBJECT                — "mailto:..." or "https://..." contact
// When any required key is absent the whole feature is DORMANT:
// isPushConfigured() is false, the subscribe API answers 503 and this
// helper sends nothing.

export type PushPayload = {
  title: string;
  body: string;
  url?: string;
};

export function vapidPublicKey(): string {
  return process.env.VAPID_PUBLIC_KEY ?? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
}

export function isPushConfigured(): boolean {
  return (
    vapidPublicKey().length > 0 &&
    (process.env.VAPID_PRIVATE_KEY ?? "").length > 0 &&
    (process.env.VAPID_SUBJECT ?? "").length > 0
  );
}

let vapidApplied = false;
function applyVapid(): boolean {
  if (!isPushConfigured()) return false;
  if (!vapidApplied) {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT as string,
      vapidPublicKey(),
      process.env.VAPID_PRIVATE_KEY as string,
    );
    vapidApplied = true;
  }
  return true;
}

export type PushSendResult = {
  attempted: number;
  sent: number;
  removed: number; // dead endpoints deleted (404/410 from the push service)
};

/**
 * Send one notification to every stored subscription of a user.
 * Subscriptions live in public.push_subscriptions (migration-009):
 * { id, user_id, endpoint (unique), p256dh, auth, created_at, last_seen_at }.
 * Dead endpoints (push service answers 404/410) are deleted so the table
 * never fills with corpses. Never throws — callers get counts.
 */
export async function sendPushToUser(
  svc: SupabaseClient,
  userId: string,
  payload: PushPayload,
): Promise<PushSendResult> {
  const result: PushSendResult = { attempted: 0, sent: 0, removed: 0 };
  if (!applyVapid()) return result;

  const { data: subs } = await svc
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", userId);
  if (!subs || subs.length === 0) return result;

  const body = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url ?? "/account",
    icon: "/icons/icon-192.png",
  });

  for (const sub of subs) {
    result.attempted += 1;
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
      );
      result.sent += 1;
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await svc.from("push_subscriptions").delete().eq("id", sub.id);
        result.removed += 1;
      } else {
        console.error("[push] send failed:", status ?? (err as Error)?.message ?? err);
      }
    }
  }
  return result;
}
