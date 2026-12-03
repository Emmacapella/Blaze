import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-dynamic";

// Resend the sign-up confirmation email (confirmation-link
// verification, Emmanuel, 3 Dec 2026).
//
// Two callers:
//  - a signed-in but unverified player (Bearer token — the verify
//    banner's Resend button): the email comes from the verified
//    token, never from the request body;
//  - a signed-out player who hit "confirm your email first" at
//    login: they send their email in the body. The response is the
//    same { ok: true } either way, so this route never reveals
//    whether an account exists for an address.
//
// Rate-limited per email (1/minute, 5/hour) and per IP (10/hour) —
// the limiter is best-effort per instance (see rateLimit.ts).
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";

  const svc = createServiceSupabase();
  const anon = createAnonSupabase();
  if (!svc || !anon) return NextResponse.json({ error: "Auth is not configured yet." }, { status: 503 });

  let email = "";
  if (token) {
    const user = await userFromToken(svc, token);
    if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    if (user.email_confirmed_at) {
      return NextResponse.json({ ok: true, alreadyVerified: true });
    }
    email = (user.email ?? "").toLowerCase().trim();
  } else {
    email = String(body.email ?? "").toLowerCase().trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    }
  }
  if (!email) return NextResponse.json({ error: "No email address to send to." }, { status: 400 });

  const limits = await Promise.all([
    rateLimit(`resend:min:${email}`, 1, 60_000),
    rateLimit(`resend:hour:${email}`, 5, 3_600_000),
    rateLimit(`resend:ip:${clientIp(req)}`, 10, 3_600_000),
  ]);
  const blocked = limits.find((l) => !l.ok);
  if (blocked) {
    return NextResponse.json(
      { error: "Please wait a bit before asking for another confirmation email.", retryAfterSec: blocked.retryAfterSec },
      { status: 429 },
    );
  }

  // Upstream errors are swallowed: whether the address has an
  // unverified account or not, the answer is the same.
  await anon.auth
    .resend({ type: "signup", email, options: { emailRedirectTo: `${SITE_URL}/confirm-email` } })
    .catch(() => null);

  return NextResponse.json({ ok: true });
}
