import { NextResponse } from "next/server";
import { supabaseConfig } from "@/lib/supabase";
import { SITE_URL } from "@/lib/site";
import { clientIp, rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

// Start a password reset. Calls Supabase Auth's recover endpoint
// server-side, which emails a reset link through the project's
// configured sender (Supabase custom SMTP — Resend). The link
// lands on /reset-password with the recovery session in the URL
// hash. Rate-limited per IP and per email (A03): when a limit is
// hit the upstream call is silently skipped — the response is the
// same either way, so limits can't be used to probe accounts.
//
// ALWAYS responds 200 { ok: true }: the response must never reveal
// whether an account exists for the email, and upstream errors are
// swallowed for the same reason.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").toLowerCase().trim();
  const { url, publicKey, hasUrl, hasPublicKey } = supabaseConfig();

  const ipHit = await rateLimit(`forgot:ip:${clientIp(req)}`, 10, 3_600_000);
  const emailHit = email ? await rateLimit(`forgot:email:${email}`, 5, 3_600_000) : { ok: true, retryAfterSec: 0 };
  const allowed = ipHit.ok && emailHit.ok;

  if (email && allowed && hasUrl && hasPublicKey) {
    try {
      await fetch(
        `${url}/auth/v1/recover?redirect_to=${encodeURIComponent(`${SITE_URL}/reset-password`)}`,
        {
          method: "POST",
          headers: {
            apikey: publicKey,
            Authorization: `Bearer ${publicKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email }),
          cache: "no-store",
        },
      );
    } catch {
      // Swallowed on purpose — see the note above.
    }
  }
  return NextResponse.json({ ok: true });
}
