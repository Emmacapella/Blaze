import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").toLowerCase().trim();
  const token = String(body.token ?? "").trim();
  const displayName = String(body.displayName ?? "").trim() || null;
  const country = String(body.country ?? "").trim() || null;
  const fingerprint = String(body.fingerprint ?? "").trim();
  const userAgent = String(body.userAgent ?? "").slice(0, 300);

  if (!email || !token) {
    return NextResponse.json({ error: "Email and code are required." }, { status: 400 });
  }
  const anon = createAnonSupabase();
  const svc = createServiceSupabase();
  if (!anon || !svc) return NextResponse.json({ error: "Auth is not configured yet." }, { status: 503 });

  const { data, error } = await anon.auth.verifyOtp({ email, token, type: "email" });
  if (error || !data.user) {
    return NextResponse.json({ error: "That code is wrong or expired. Request a new one." }, { status: 400 });
  }
  const user = data.user;

  // 1 account per device: if this fingerprint already belongs to someone
  // else, flag this profile for admin review and block.
  if (fingerprint) {
    const { data: existing } = await svc
      .from("devices")
      .select("user_id")
      .eq("fingerprint_hash", fingerprint)
      .maybeSingle();
    if (existing && existing.user_id !== user.id) {
      await svc.from("profiles").upsert({
        id: user.id, email, display_name: displayName, country,
        flagged: true, flag_reason: "Device already linked to another account",
      });
      return NextResponse.json(
        { error: "This device is already linked to another Blaze account. Your account has been flagged for review." },
        { status: 403 },
      );
    }
  }

  const { error: upErr } = await svc.from("profiles").upsert({
    id: user.id, email, display_name: displayName, country,
  });
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  if (fingerprint) {
    await svc.from("devices").upsert(
      { user_id: user.id, fingerprint_hash: fingerprint, user_agent: userAgent, last_seen_at: new Date().toISOString() },
      { onConflict: "fingerprint_hash" },
    );
  }

  const { data: ledger } = await svc
    .from("points_ledger")
    .select("amount, status")
    .eq("user_id", user.id);
  let pending = 0, available = 0;
  for (const row of ledger ?? []) {
    if (row.status === "pending") pending += row.amount;
    if (row.status === "available") available += row.amount;
  }

  return NextResponse.json({
    user: { id: user.id, email, displayName, country },
    points: { pending, available },
  });
}
