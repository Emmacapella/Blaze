import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { ensureRounds, getWagerSettings } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// M4 (Security & Correctness Review, 3 Dec 2026) — Crash round-creation
// cron target. Vercel Cron hits this route (GET) every minute (see
// vercel.json). It is NOT a user route: it requires the CRON_SECRET env
// as `Authorization: Bearer <secret>` (the header Vercel Cron itself
// sends when CRON_SECRET is set — the same pattern as /api/push/remind),
// and stays dormant (503) until that secret exists.
//
// Why it exists: round creation used to ride on the PUBLIC
// /api/wager/crash-rounds route — heavy write work on an anonymous hit.
// Creation now happens here (platform-triggered) and on the signed-in
// paths (state poll + bet placement both call ensureRounds). The chain
// tops up until the newest round launches in the future and backfills
// any gap from the previous round's crash moment, so a one-minute
// cadence keeps a live round + a bettable next round in place even with
// zero players online; while anyone is playing, the signed-in polls
// keep it topped up continuously.

// Constant-time secret comparison (same as /api/push/remind, L1) — a
// plain !== leaks the secret byte-by-byte through response timing.
// Length is checked first because timingSafeEqual throws on mismatches.
function cronSecretMatches(header: string, secret: string): boolean {
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function handle(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret) return NextResponse.json({ error: "not configured" }, { status: 503 });
  if (!cronSecretMatches(req.headers.get("authorization") ?? "", secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const settings = await getWagerSettings(svc);
  await ensureRounds(svc, settings);
  return NextResponse.json({ ok: true });
}

export async function GET(req: Request) { return handle(req); }
export async function POST(req: Request) { return handle(req); }
