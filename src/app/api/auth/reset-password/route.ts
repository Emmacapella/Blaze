import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";
import { passwordIssue } from "@/lib/password";

export const dynamic = "force-dynamic";

// Complete a password reset (Security & Correctness Review,
// 3 Dec 2026 — H2). The old build accepted ANY valid session token,
// so a stolen session could take the account over by setting a new
// password. Now the caller must prove a real recovery grant:
//
//  - Preferred: { tokenHash, email } from the reset email, verified
//    server-side with Supabase verifyOtp (type "recovery"). This
//    needs the Supabase recovery email template to link straight
//    to /reset-password carrying token_hash + email — see the
//    delivery report; the page already forwards both when present.
//  - Fallback (today's template, which lands a session in the URL
//    hash): the session token must be an email-link session — its
//    JWT amr contains an "otp" entry (password logins carry
//    "password") — issued within the last 15 minutes.
//
// After a successful reset, ALL of the user's sessions are revoked
// globally, and suspended accounts cannot reset at all.
function jwtClaims(token: string): { amr?: Array<{ method?: string }>; iat?: number } | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return JSON.parse(json) as { amr?: Array<{ method?: string }>; iat?: number };
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const body = await req.json().catch(() => ({}));
  const accessToken = String(body.accessToken ?? "");
  const tokenHash = String(body.tokenHash ?? "");
  const email = String(body.email ?? "").toLowerCase().trim();
  const password = String(body.password ?? "");
  const confirm = String(body.confirm ?? "");

  const pwIssue = passwordIssue(password);
  if (pwIssue) {
    return NextResponse.json({ error: pwIssue }, { status: 400 });
  }
  if (password !== confirm) {
    return NextResponse.json({ error: "Passwords do not match." }, { status: 400 });
  }

  const invalid = () =>
    NextResponse.json(
      { error: "This reset link is invalid or has expired. Please request a new one." },
      { status: 401 },
    );

  let userId: string | null = null;
  let sessionToken = "";

  if (tokenHash) {
    const { data, error } = await svc.auth.verifyOtp({
      type: "recovery",
      token_hash: tokenHash,
      ...(email ? { email } : {}),
    } as { type: "recovery"; token_hash: string; email?: string });
    if (error || !data.user) { console.warn("reset rejected: recovery grant invalid"); return invalid(); }
    userId = data.user.id;
    sessionToken = data.session?.access_token ?? "";
  } else if (accessToken) {
    const user = await userFromToken(svc, accessToken);
    if (!user) return invalid();
    // A04 escape hatch: the exact claim layout of a Supabase
    // recovery session is UNVERIFIED against the live project, so
    // the fallback window is an env knob — set
    // RESET_SESSION_FALLBACK_MINUTES=0 to disable the session
    // fallback entirely (token_hash grants only) if the claim
    // check ever misbehaves in production.
    const rawMinutes = Number(process.env.RESET_SESSION_FALLBACK_MINUTES ?? "15");
    const fallbackMinutes = Number.isFinite(rawMinutes) ? Math.max(0, rawMinutes) : 15;
    if (fallbackMinutes === 0) { console.warn("reset rejected: session fallback disabled by env"); return invalid(); }
    const claims = jwtClaims(accessToken);
    const viaEmailLink = !!claims?.amr?.some((a) => a?.method === "otp");
    const fresh = !!claims?.iat && Date.now() / 1000 - claims.iat <= fallbackMinutes * 60;
    if (!viaEmailLink) { console.warn("reset rejected: session is not from an email link"); return invalid(); }
    if (!fresh) { console.warn("reset rejected: email-link session is stale"); return invalid(); }
    userId = user.id;
    sessionToken = accessToken;
  } else {
    return invalid();
  }

  const { data: profile } = await svc
    .from("profiles").select("flagged").eq("id", userId).maybeSingle();
  if (profile?.flagged) {
    return NextResponse.json({ error: "This account has been suspended." }, { status: 403 });
  }

  const { error } = await svc.auth.admin.updateUserById(userId, { password });
  if (error) {
    console.error("reset-password update failed:", (error as { code?: string }).code ?? "unknown");
    return NextResponse.json({ error: "Could not set your new password. Please request a new reset link." }, { status: 500 });
  }

  // Revoke every session for this user, everywhere — including any
  // session an attacker might be holding.
  if (sessionToken) {
    const { error: soErr } = await svc.auth.admin.signOut(sessionToken, "global");
    if (soErr) console.error("reset-password global sign-out failed:", (soErr as { code?: string }).code ?? "unknown");
  }
  return NextResponse.json({ ok: true });
}
