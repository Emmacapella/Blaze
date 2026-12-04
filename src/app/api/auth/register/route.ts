import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";
import { deviceUserByCookie, pointsSummary, recordDevice } from "@/lib/accounts";
import { SITE_URL } from "@/lib/site";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { isDisposableEmail, normalizeEmail } from "@/lib/email";
import { DEVICE_COOKIE, deviceCookieOptions, hashDeviceCookie, newDeviceCookieValue, readDeviceCookie } from "@/lib/deviceCookie";
import { verifyTurnstile } from "@/lib/turnstile";
import { passwordIssue } from "@/lib/password";

export const dynamic = "force-dynamic";

// Sign-up with email + password — email verification via confirmation
// link (Emmanuel's decision, 3 Dec 2026). The account is created
// through Supabase Auth's real sign-up, so Supabase sends the
// confirmation email and the account starts UNVERIFIED until the
// player clicks the link, which lands on /confirm-email. The mailer
// is config-only (Supabase custom SMTP) — no credentials in code.
//
// Security package (3 Dec 2026 review — H1/M7):
//  - sign-ups are rate-limited per IP and keyed by the NORMALISED
//    email (see src/lib/email.ts); disposable inboxes are refused;
//  - a duplicate sign-up returns the SAME response as a fresh
//    unverified one — this route never confirms an account exists;
//  - device signals: a server-issued device cookie or a fingerprint
//    already bound to an account blocks the sign-up as a review
//    case (worded that way — never as a ban);
//  - Turnstile verifies here when its secret key is configured.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const typedEmail = String(body.email ?? "").toLowerCase().trim();
  const email = normalizeEmail(typedEmail);
  const password = String(body.password ?? "");
  const displayName = String(body.displayName ?? "").trim() || null;
  const country = String(body.country ?? "").trim() || null;
  const fingerprint = String(body.fingerprint ?? "").trim();
  const userAgent = String(body.userAgent ?? "");
  const turnstileToken = String(body.turnstileToken ?? "");

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (isDisposableEmail(email)) {
    return NextResponse.json(
      { error: "Please use a permanent email address — temporary inboxes can't be used to recover an account or receive payouts." },
      { status: 400 },
    );
  }
  const pwIssue = passwordIssue(password, email);
  if (pwIssue) {
    return NextResponse.json({ error: pwIssue }, { status: 400 });
  }
  // A01: the device binding is created here, so the fingerprint
  // must be present and well-formed — a missing or malformed one
  // never means "skip the check". The real client always sends
  // fp_<hex> (see fingerprint() on /account).
  if (!/^fp_[0-9a-f]{4,64}$/.test(fingerprint)) {
    return NextResponse.json(
      { error: "We couldn't identify this device. Please try signing up from a standard browser." },
      { status: 400 },
    );
  }

  const ip = clientIp(req);
  // Recheck N2: fail closed — if the Postgres limiter errors,
  // sign-ups pause rather than run unbraked.
  const rl = await rateLimit(`register:ip:${ip}`, 3, 3_600_000, { failClosed: true });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many sign-ups from this connection. Please wait a while and try again.", retryAfterSec: rl.retryAfterSec },
      { status: 429 },
    );
  }
  const ts = await verifyTurnstile(turnstileToken, ip);
  if (!ts.ok) {
    return NextResponse.json(
      { error: "We couldn't confirm you're human — please complete the check on the form and try again." },
      { status: 400 },
    );
  }

  const svc = createServiceSupabase();
  const anon = createAnonSupabase();
  if (!svc || !anon) return NextResponse.json({ error: "Auth is not configured yet." }, { status: 503 });

  // The generic "check your inbox" answer — returned for a fresh
  // sign-up AND for every duplicate shape, so the response never
  // reveals whether the address already has an account.
  const generic = () =>
    NextResponse.json({ user: null, points: null, accessToken: null, verificationRequired: true });

  const { data: existingProfile } = await svc
    .from("profiles").select("id").eq("email", email).maybeSingle();
  const { data: typedProfile } = typedEmail !== email
    ? await svc.from("profiles").select("id").eq("email", typedEmail).maybeSingle()
    : { data: null };
  if (existingProfile || typedProfile) return generic();

  // Device signals — checked BEFORE anything is created. A bound
  // device blocks the sign-up as a review case (Emmanuel's rule,
  // reworded by the 3 Dec 2026 security review): one account per
  // device, and the player is pointed at the account they have.
  const deviceBlock = () =>
    NextResponse.json(
      { error: "This device is already linked to another Blaze account, so a new account can't be created on it. If this device is yours, sign in with your existing account — or use Forgot password on the sign-in form if you can't get in." },
      { status: 403 },
    );
  const cookieValue = readDeviceCookie(req);
  const cookieHash = cookieValue ? hashDeviceCookie(cookieValue) : null;
  if (cookieHash && (await deviceUserByCookie(svc, cookieHash))) {
    return deviceBlock();
  }
  const { data: boundDevice } = await svc
    .from("devices").select("user_id").eq("fingerprint_hash", fingerprint).maybeSingle();
  if (boundDevice) return deviceBlock();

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
    if (/already|registered|exists/i.test(error?.message ?? "")) return generic();
    console.error("register signUp failed:", (error as { code?: string } | null)?.code ?? "no_user");
    return NextResponse.json({ error: "Could not create the account — please try again." }, { status: 400 });
  }
  const user = data.user;
  // Supabase obfuscates a duplicate sign-up as a user with no
  // identities — same generic answer as any duplicate.
  if (Array.isArray(user.identities) && user.identities.length === 0) return generic();

  const { error: upErr } = await svc.from("profiles").upsert({ id: user.id, email, display_name: displayName, country });
  if (upErr) {
    console.error("register profile upsert failed:", (upErr as { code?: string }).code ?? "unknown");
    return NextResponse.json({ error: "Could not create the account — please try again." }, { status: 500 });
  }

  // Issue the server-side device cookie on first sight; an existing
  // unbound cookie is kept and attached to this account's row.
  let issueValue: string | null = null;
  let attachHash = cookieHash;
  if (!attachHash) {
    issueValue = newDeviceCookieValue();
    attachHash = hashDeviceCookie(issueValue);
  }
  await recordDevice(svc, user.id, fingerprint, userAgent, attachHash);

  const emailVerified = !!user.email_confirmed_at;
  const res = NextResponse.json({
    user: { id: user.id, email, displayName, country, emailVerified },
    points: await pointsSummary(svc, user.id),
    // A session exists immediately only when the project does not
    // require confirmation; with confirmation on, the player clicks
    // the emailed link (which signs them in verified) or logs in
    // after confirming.
    accessToken: data.session?.access_token ?? null,
    verificationRequired: !emailVerified,
  });
  if (issueValue) res.cookies.set(DEVICE_COOKIE, issueValue, deviceCookieOptions);
  return res;
}
