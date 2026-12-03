import { NextResponse } from "next/server";
import { supabaseConfig } from "@/lib/supabase";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-dynamic";

// Start a password reset. Calls Supabase Auth's recover endpoint
// server-side, which emails a reset link via Supabase's built-in sender
// (no custom SMTP — Gmail SMTP is parked). The link lands on
// /reset-password with the recovery token in the URL hash.
//
// ALWAYS responds 200 { ok: true }: the response must never reveal
// whether an account exists for the email, and upstream errors are
// swallowed for the same reason.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").toLowerCase().trim();
  const { url, publicKey, hasUrl, hasPublicKey } = supabaseConfig();

  if (email && hasUrl && hasPublicKey) {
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
