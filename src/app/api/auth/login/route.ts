import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";
import { deviceConflict, deviceUserByCookie, flagForReview, pointsSummary, recordDevice } from "@/lib/accounts";
import { DEVICE_COOKIE, deviceCookieOptions, hashDeviceCookie, newDeviceCookieValue, readDeviceCookie } from "@/lib/deviceCookie";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { normalizeEmail } from "@/lib/email";

export const dynamic = "force-dynamic";

// Log in with email + password.
//
// Security package (3 Dec 2026 review — H1/M7):
//  - EVERY sign-in failure returns the same generic answer. An
//    earlier build distinguished "email not confirmed", which let
//    anyone probe whether an address has an account and what state
//    it is in. The sign-in form offers a resend-confirmation action
//    unconditionally instead, and the resend route answers
//    generically too. (With Confirm email ON, Supabase still
//    refuses password sign-in until the link is clicked — the form
//    copy says exactly that.)
//  - Device signals no longer suspend anyone. The fingerprint is a
//    weak, spoofable signal and identical phone models collide, so
//    a device bound to a different account now records a
//    NON-suspending review flag for admin and the player signs in
//    and plays. The device row is NOT rebound in that case.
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

  // A03: brute-force / credential-stuffing brake — per IP and per
  // account identifier. The 429 reveals nothing about the account;
  // it is keyed by the attempt, and honest users under these
  // ceilings never see it.
  // Recheck N2: the per-account key uses Part 2's normalizeEmail —
  // the same normaliser sign-up keys accounts by — so "+tag" and
  // Gmail dot variants of one mailbox share ONE bucket instead of
  // each getting a fresh allowance. (The sign-in itself still uses
  // the address as typed; only the limiter key is normalised.)
  // Both hits fail CLOSED: if the Postgres limiter errors, sign-in
  // attempts pause rather than run unbraked.
  const ip = clientIp(req);
  const ipHit = await rateLimit(`login:ip:${ip}`, 30, 900_000, { failClosed: true });
  const emailHit = await rateLimit(`login:email:${normalizeEmail(email)}`, 20, 3_600_000, { failClosed: true });
  if (!ipHit.ok || !emailHit.ok) {
    return NextResponse.json(
      { error: "Too many sign-in attempts. Please wait a few minutes and try again.", retryAfterSec: Math.max(ipHit.retryAfterSec, emailHit.retryAfterSec) },
      { status: 429 },
    );
  }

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

  // Device signals (weak fingerprint + server-issued cookie): on a
  // cross-account match, flag for human review and carry on — no
  // suspension, no device rebinding.
  const cookieValue = readDeviceCookie(req);
  const cookieHash = cookieValue ? hashDeviceCookie(cookieValue) : null;
  const cookieOwner = cookieHash ? await deviceUserByCookie(svc, cookieHash) : null;
  const fpConflict = await deviceConflict(svc, fingerprint, user.id);
  const cookieConflict = cookieOwner !== null && cookieOwner !== user.id;
  if (fpConflict || cookieConflict) {
    await flagForReview(
      svc,
      user.id,
      cookieConflict
        ? "Signed in on a device whose server-issued cookie belongs to another account"
        : "Signed in on a device linked to another account",
    );
  } else {
    // Clean sign-in: record the device, issuing the server cookie
    // on first sight (or attaching an existing unbound one).
    let issueValue: string | null = null;
    let attachHash = cookieHash;
    if (!attachHash) {
      issueValue = newDeviceCookieValue();
      attachHash = hashDeviceCookie(issueValue);
    }
    await recordDevice(svc, user.id, fingerprint, userAgent, attachHash);
    const res = NextResponse.json({
      user: {
        id: user.id, email,
        displayName: profile?.display_name ?? null,
        country: profile?.country ?? null,
        emailVerified: !!user.email_confirmed_at,
      },
      points: await pointsSummary(svc, user.id),
      accessToken: data.session?.access_token ?? null,
    });
    if (issueValue) res.cookies.set(DEVICE_COOKIE, issueValue, deviceCookieOptions);
    return res;
  }

  return NextResponse.json({
    user: {
      id: user.id, email,
      displayName: profile?.display_name ?? null,
      country: profile?.country ?? null,
      emailVerified: !!user.email_confirmed_at,
    },
    points: await pointsSummary(svc, user.id),
    accessToken: data.session?.access_token ?? null,
  });
}
