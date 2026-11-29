import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";
import { deviceConflict, pointsSummary, recordDevice } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Log in with email + password. No email is sent at any point.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").toLowerCase().trim();
  const password = String(body.password ?? "");
  const fingerprint = String(body.fingerprint ?? "").trim();
  const userAgent = String(body.userAgent ?? "");

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required." }, { status: 400 });
  }
  const anon = createAnonSupabase();
  const svc = createServiceSupabase();
  if (!anon || !svc) return NextResponse.json({ error: "Auth is not configured yet." }, { status: 503 });

  const { data, error } = await anon.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    return NextResponse.json({ error: "Wrong email or password." }, { status: 401 });
  }
  const user = data.user;

  const { data: profile } = await svc
    .from("profiles")
    .select("display_name, country, flagged")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.flagged) {
    return NextResponse.json({ error: "This account has been suspended." }, { status: 403 });
  }
  if (await deviceConflict(svc, fingerprint, user.id)) {
    // Emmanuel's rule (29 Nov 2026): one device, one account. Signing an
    // account in on a device already linked to a DIFFERENT account bans
    // the account being signed into (flagged for admin review, same
    // machinery as the registration-time rule). The device's original
    // account is NOT touched — its owner may be innocent.
    await svc
      .from("profiles")
      .update({ flagged: true, flag_reason: "Signed in on a device linked to another account" })
      .eq("id", user.id);
    return NextResponse.json(
      { error: "This device is already linked to another Blaze account. Your account has been flagged for review." },
      { status: 403 },
    );
  }
  await recordDevice(svc, user.id, fingerprint, userAgent);

  return NextResponse.json({
    user: {
      id: user.id, email,
      displayName: profile?.display_name ?? null,
      country: profile?.country ?? null,
    },
    points: await pointsSummary(svc, user.id),
    accessToken: data.session?.access_token ?? null,
  });
}
