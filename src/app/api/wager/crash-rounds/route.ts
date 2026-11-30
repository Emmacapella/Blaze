import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { currentRound, ensureRounds, getWagerSettings, roundView } from "@/lib/wager/server";
import type { CrashRound } from "@/lib/wager/rounds";

export const dynamic = "force-dynamic";

// GET /api/wager/crash-rounds — PUBLIC round history + verification data.
// Finished rounds include their revealed server seed so anyone can
// recompute the crash point (sha256(seed) must equal the hash that was
// public before the round, HMAC(seed, "crash:" + number) gives the
// result). The current round exposes only its hash commitment.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const settings = await getWagerSettings(svc);
  await ensureRounds(svc, settings);
  const now = Date.now();
  // Paging for the Rounds → History table's "Show More" (30 at a time):
  // limit/offset are parsed and capped server-side; defaults keep the
  // original behaviour (recent 50) for existing callers.
  const q = new URL(req.url).searchParams;
  const limitRaw = Number(q.get("limit"));
  const offsetRaw = Number(q.get("offset"));
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 50;
  const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? Math.min(offsetRaw, 5000) : 0;
  const { data } = await svc.from("crash_rounds").select("*")
    .lte("crashed_at", new Date(now).toISOString())
    .order("round_number", { ascending: false }).range(offset, offset + limit - 1);
  const cur = await currentRound(svc, now);
  return NextResponse.json({
    limit,
    offset,
    rounds: ((data ?? []) as CrashRound[]).map((r) => ({
      number: r.round_number,
      crashPoint: r.crash_cents / 100,
      serverSeedHash: r.server_seed_hash,
      revealedServerSeed: r.server_seed,
      startedAt: r.started_at,
      crashedAt: r.crashed_at,
    })),
    current: cur ? roundView(cur, now) : null,
    serverNow: Date.now(),
  });
}
