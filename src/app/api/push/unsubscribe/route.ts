import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Part 21 — POST /api/push/unsubscribe: remove the caller's own push
// subscription. Body {endpoint}. The delete is scoped to the verified
// Bearer token's user_id, so a caller can only ever delete their own
// rows — an endpoint belonging to someone else is untouched.
// Deliberately NOT gated on the VAPID keys: cleanup must keep working
// even if push is later de-configured.
export async function POST(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "not configured" }, { status: 503 });

  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  let body: unknown;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const endpoint = typeof (body as { endpoint?: unknown })?.endpoint === "string"
    ? (body as { endpoint: string }).endpoint
    : "";
  if (!endpoint || endpoint.length > 2048) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const { error } = await svc
    .from("push_subscriptions")
    .delete()
    .eq("user_id", user.id)
    .eq("endpoint", endpoint);
  if (error) {
    console.error("[push] unsubscribe delete failed:", error.code ?? error.message);
    return NextResponse.json({ error: "Could not remove subscription." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
