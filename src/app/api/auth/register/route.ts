import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";
import { pointsSummary, recordDevice } from "@/lib/accounts";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-dynamic";

// Sign-up with email + password — email verification via confirmation
// link (Emmanuel's decision, 3 Dec 2026, superseding the parked OTP
// plan and the old Admin-API auto-confirm flow). The account is
// created through Supabase Auth's real sign-up, so Supabase sends the
// confirmation email and the account starts UNVERIFIED
// (email_confirmed_at null) until the player clicks the link, which
// lands on /confirm-email. The mailer is config-only (Supabase sender
// / custom SMTP in the dashboard) — no credentials in this code.
// Verification state is read from Supabase, server-side only.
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
  const anon = createAnonSupabase();
  if (!svc || !anon) return NextResponse.json({ error: "Auth is not configured yet." }, { status: 503 });

  const { data: existingProfile } = await svc.from("profiles").select("id").eq("email", email).maybeSingle();
  if (existingProfile) {
    return NextResponse.json({ error: "An account with this email already exists. Log in instead." }, { status: 409 });
  }

  // One device, one account — checked BEFORE anything is created
  // (Emmanuel's rule, 29 Nov 2026): registration on a device already
  // bound to an account is simply blocked; no account exists yet,
  // so there is nothing to ban or flag.
  if (fingerprint) {
    const { data: boundDevice } = await svc
      .from("devices").select("user_id").eq("fingerprint_hash", fingerprint).maybeSingle();
    if (boundDevice) {
      return NextResponse.json(
        { error: "This device is already linked to another Blaze account." },
        { status: 403 },
      );
    }
  }

  // Real sign-up: Supabase sends the confirmation email (when the
  // project's Confirm-email setting is on) and the user starts
  // unverified. The confirmation link lands on /confirm-email.
  const { data, error } = await anon.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: `${SITE_URL}/confirm-email`,
      data: { display_name: displayName, country },
    },
  });
  if (error || !data.user) {
    const taken = /already|registered|exists/i.test(error?.message ?? "");
    return NextResponse.json(
      { error: taken ? "An account with this email already exists. Log in instead." : "Could not create the account — please try again." },
      { status: taken ? 409 : 400 },
    );
  }
  const user = data.user;
  // Supabase obfuscates a duplicate sign-up as a user with no
  // identities — treat it as the duplicate it is.
  if (Array.isArray(user.identities) && user.identities.length === 0) {
    return NextResponse.json({ error: "An account with this email already exists. Log in instead." }, { status: 409 });
  }

  const { error: upErr } = await svc.from("profiles").upsert({ id: user.id, email, display_name: displayName, country });
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });
  await recordDevice(svc, user.id, fingerprint, userAgent);

  const emailVerified = !!user.email_confirmed_at;
  return NextResponse.json({
    user: { id: user.id, email, displayName, country, emailVerified },
    points: await pointsSummary(svc, user.id),
    // A session exists immediately only when the project does not
    // require confirmation; with confirmation on, the player clicks
    // the emailed link (which signs them in verified) or logs in
    // after confirming.
    accessToken: data.session?.access_token ?? null,
    verificationRequired: !emailVerified,
  });
}
