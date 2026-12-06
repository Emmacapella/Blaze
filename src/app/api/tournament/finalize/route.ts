import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// Constant-time secret comparison (Security Recheck R4, 6 Dec) — a plain
// !== leaks the secret byte-by-byte through response timing. Length is
// checked first because timingSafeEqual throws on mismatched lengths.
// Same helper shape as /api/push/remind.
function cronSecretMatches(header: string, secret: string): boolean {
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Part 7 — Tournament finalisation cron target (Security Review M5).
// Vercel Cron hits this route (GET) daily at 00:10 UTC (see vercel.json).
// It is NOT a user route: it requires the CRON_SECRET env as
// `Authorization: Bearer <secret>` (the header Vercel Cron itself sends
// when CRON_SECRET is set), and stays dormant (503) until that secret
// exists — the same pattern as /api/push/remind.
//
// All the work happens inside the finalize_tournament() SQL function
// (migration-025): revenue accrual into the tournament fund, then every
// completed week's pool allocation + results + winners' USDT prizes in
// the admin payout queue — in ONE transaction, so a failure can never
// leave a week half-settled. Finalisation used to run inside the public
// leaderboard request; it does not any more.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const auth = req.headers.get("authorization") ?? "";
  if (!cronSecretMatches(auth, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const { data, error } = await svc.rpc("finalize_tournament");
  if (error) {
    console.error("[tournament] finalize failed:", error.code ?? error.message);
    return NextResponse.json(
      { error: "Finalisation failed — run supabase/migration-025-tournament-finalize.sql if the function is missing." },
      { status: 500 },
    );
  }
  return NextResponse.json({ ok: true, ...(data as Record<string, unknown>) });
}
