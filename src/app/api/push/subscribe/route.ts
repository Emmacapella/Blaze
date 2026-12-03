import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";
import { isPushConfigured } from "@/lib/push";

export const dynamic = "force-dynamic";

// Part 21 — POST /api/push/subscribe: store the caller's browser push
// subscription in public.push_subscriptions (migration-009).
// Identity comes ONLY from the verified Bearer token — the user_id in
// the row is the token's user, never anything the client sends. The
// subscription is upserted by endpoint (the table's unique column), so
// re-subscribing the same browser refreshes its keys — but an endpoint
// already bound to a DIFFERENT user is never rebound (Security Review
// 3 Dec, M6): the request is refused instead.
// Flagged accounts cannot subscribe. When the VAPID env keys are absent
// the feature is dormant and this answers 503 {error:"not configured"}.
//
// Endpoint hosts are allowlisted to the real browser push services
// (M6): without this, any https:// URL would be stored and the server
// would later send push requests to a user-chosen host.
const PUSH_HOSTS_EXACT = new Set([
  "fcm.googleapis.com", // Chrome / Chromium / Edge (FCM)
  "updates.push.services.mozilla.com", // Firefox
  "web.push.apple.com", // Safari
]);
function isPushHost(hostname: string): boolean {
  if (PUSH_HOSTS_EXACT.has(hostname)) return true;
  // Windows Notification Service: e.g. wn1-xxx.notify.windows.com
  if (hostname.endsWith(".notify.windows.com")) return true;
  return false;
}
export async function POST(req: Request) {
  if (!isPushConfigured()) {
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "not configured" }, { status: 503 });

  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: profile } = await svc
    .from("profiles").select("flagged").eq("id", user.id).maybeSingle();
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
  if (profile.flagged) return NextResponse.json({ error: "This account has been suspended." }, { status: 403 });

  let body: unknown;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const b = (body ?? {}) as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
  const endpoint = typeof b.endpoint === "string" ? b.endpoint : "";
  const p256dh = typeof b.keys?.p256dh === "string" ? b.keys.p256dh : "";
  const authKey = typeof b.keys?.auth === "string" ? b.keys.auth : "";

  // Validate the shape the push service gave the browser — endpoint must
  // be an https URL on a known push-service host (M6 allowlist), with no
  // embedded credentials; keys are short base64url strings. Nothing else
  // about the body is trusted or stored.
  let endpointOk = false;
  try {
    const u = new URL(endpoint);
    endpointOk =
      u.protocol === "https:" &&
      !u.username && !u.password &&
      isPushHost(u.hostname);
  } catch { endpointOk = false; }
  if (!endpointOk || endpoint.length > 2048) {
    return NextResponse.json({ error: "Invalid subscription." }, { status: 400 });
  }
  if (!p256dh || p256dh.length > 512 || !authKey || authKey.length > 512) {
    return NextResponse.json({ error: "Invalid subscription." }, { status: 400 });
  }

  // M6: never rebind another user's endpoint. An endpoint row that
  // already belongs to someone else is refused outright (check-then-
  // upsert, the same pattern as Part 20's reward claims); only the
  // owning user may refresh its keys.
  const { data: existing } = await svc
    .from("push_subscriptions").select("user_id").eq("endpoint", endpoint).maybeSingle();
  if (existing && existing.user_id !== user.id) {
    return NextResponse.json(
      { error: "This subscription belongs to another account." },
      { status: 409 },
    );
  }

  const { error } = await svc.from("push_subscriptions").upsert(
    {
      user_id: user.id,
      endpoint,
      p256dh,
      auth: authKey,
      last_seen_at: new Date().toISOString(),
    },
    { onConflict: "endpoint" },
  );
  if (error) {
    console.error("[push] subscribe upsert failed:", error.code ?? error.message);
    return NextResponse.json({ error: "Could not save subscription." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
