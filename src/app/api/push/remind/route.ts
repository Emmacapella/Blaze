import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { dailyMarker, utcDateStr } from "@/lib/rewards";
import { isPushConfigured, sendPushToUser } from "@/lib/push";

export const dynamic = "force-dynamic";

// Part 21 — Streak reminder cron target. Vercel Cron hits this route
// (GET) daily at 17:00 UTC (see vercel.json). It is NOT a user route:
// it requires the CRON_SECRET env as `Authorization: Bearer <secret>`
// (the header Vercel Cron itself sends when CRON_SECRET is set), and
// stays dormant (503) until that secret exists.
//
// Who gets reminded: users who claimed YESTERDAY's daily bonus but not
// today's — the exact population whose streak dies at UTC midnight.
// Claims are tokens_ledger rows with Part 20's source_ref markers
// ("daily:<UTC date>", see src/lib/rewards.ts dailyMarker/utcDateStr —
// reused here, not re-derived). Flagged accounts are skipped.

// Constant-time secret comparison (Security Review 3 Dec, L1) — a plain
// !== leaks the secret byte-by-byte through response timing. Length is
// checked first because timingSafeEqual throws on mismatched lengths.
function cronSecretMatches(header: string, secret: string): boolean {
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

function yesterdayStr(today: string): string {
  const d = new Date(`${today}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return utcDateStr(d);
}

async function handle(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret) return NextResponse.json({ error: "not configured" }, { status: 503 });
  if (!isPushConfigured()) {
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }
  const auth = req.headers.get("authorization") ?? "";
  if (!cronSecretMatches(auth, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "not configured" }, { status: 503 });

  const today = utcDateStr(new Date());
  const yesterday = yesterdayStr(today);

  const { data: rows, error } = await svc
    .from("tokens_ledger")
    .select("user_id, source_ref")
    .in("source_ref", [dailyMarker(yesterday), dailyMarker(today)]);
  if (error) {
    console.error("[push] remind lookup failed:", error.code ?? error.message);
    return NextResponse.json({ error: "Lookup failed" }, { status: 500 });
  }

  const claimedYesterday = new Set<string>();
  const claimedToday = new Set<string>();
  for (const row of rows ?? []) {
    if (row.source_ref === dailyMarker(yesterday)) claimedYesterday.add(row.user_id);
    else if (row.source_ref === dailyMarker(today)) claimedToday.add(row.user_id);
  }
  const candidates = [...claimedYesterday].filter((id) => !claimedToday.has(id));
  if (candidates.length === 0) {
    return NextResponse.json({ ok: true, candidates: 0, notified: 0, sent: 0 });
  }

  // Skip flagged accounts — suspended users get no nudges.
  const { data: profiles } = await svc
    .from("profiles").select("id, flagged").in("id", candidates);
  const flagged = new Set((profiles ?? []).filter((p) => p.flagged).map((p) => p.id));
  const targets = candidates.filter((id) => !flagged.has(id));

  let notified = 0;
  let sent = 0;
  for (const userId of targets) {
    const r = await sendPushToUser(svc, userId, {
      title: "🔥 Keep your Blaze streak alive",
      body: "🔥 Your Blaze streak ends tonight — claim today's bonus",
      url: "/account",
    });
    if (r.sent > 0) notified += 1;
    sent += r.sent;
  }
  return NextResponse.json({ ok: true, candidates: targets.length, notified, sent });
}

export async function GET(req: Request) { return handle(req); }
export async function POST(req: Request) { return handle(req); }
