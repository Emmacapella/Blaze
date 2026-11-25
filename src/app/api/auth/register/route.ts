import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";
import { deviceConflict, pointsSummary, recordDevice } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Sign-up with email + password. The account is created pre-confirmed via
// the Admin API, so NO email is sent — this works while email OTP is parked.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").toLowerCase().trim();
  const password = String(body.password ?? "");
  const displayName = String(body.displayName ?? "").trim() || null;
  const country = String(body.country ?? "").trim() || null;
  const fingerprint = String(body.fingerprint ?? "").trim();
  const userAgent = String(body.userAgent ?? "");

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (password.length < 6) {
    return NextResponse.json({ error: "Password must be at least 6 characters." }, { status: 400 });
  }
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Auth is not configured yet." }, { status: 503 });

  const { data: existingProfile } = await svc.from("profiles").select("id").eq("email", email).maybeSingle();
  if (existingProfile) {
    return NextResponse.json({ error: "An account with this email already exists. Log in instead." }, { status: 409 });
  }

  const { data, error } = await svc.auth.admin.createUser({
    email, password, email_confirm: true,
    user_metadata: { display_name: displayName, country },
  });
  if (error || !data.user) {
    return NextResponse.json({ error: error?.message ?? "Could not create the account." }, { status: 400 });
  }
  const user = data.user;

  if (await deviceConflict(svc, fingerprint, user.id)) {
    await svc.from("profiles").upsert({
      id: user.id, email, display_name: displayName, country,
      flagged: true, flag_reason: "Device already linked to another account",
    });
    return NextResponse.json(
      { error: "This device is already linked to another Blaze account. Your account has been flagged for review." },
      { status: 403 },
    );
  }

  const { error: upErr } = await svc.from("profiles").upsert({ id: user.id, email, display_name: displayName, country });
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });
  await recordDevice(svc, user.id, fingerprint, userAgent);

  // Mint a real session token server-side so the client never has to
  // assert its own identity.
  let accessToken: string | null = null;
  const anon = createAnonSupabase();
  if (anon) {
    const { data: session } = await anon.auth.signInWithPassword({ email, password });
    accessToken = session.session?.access_token ?? null;
  }
  return NextResponse.json({
    user: { id: user.id, email, displayName, country },
    points: await pointsSummary(svc, user.id),
    accessToken,
  });
}
