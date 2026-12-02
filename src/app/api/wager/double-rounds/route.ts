import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { currentDoubleRound, doubleRoundView, ensureDoubleRounds, getWagerSettings } from "@/lib/wager/server";
import { colorOfValue } from "@/lib/wager/double";
import type { DoubleRound } from "@/lib/wager/double-rounds";

export const dynamic = "force-dynamic";

// GET /api/wager/double-rounds — PUBLIC round history + verification
// data, mirroring crash-rounds. Finished rounds include their revealed
// server seed so anyone can recompute the result (sha256(seed) must
// equal the hash public before the round; HMAC(seed, "double:" + number)
// -> first 13 hex / 2^52 -> floor(u x 15) -> segment). The current round
// exposes only its hash commitment.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  await getWagerSettings(svc);
  await ensureDoubleRounds(svc);
  const now = Date.now();
  const q = new URL(req.url).searchParams;
  const limitRaw = Number(q.get("limit"));
  const offsetRaw = Number(q.get("offset"));
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 50;
  const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? Math.min(offsetRaw, 5000) : 0;
  const { data } = await svc.from("double_rounds").select("*")
    .lte("rolled_at", new Date(now).toISOString())
    .order("round_number", { ascending: false }).range(offset, offset + limit - 1);
  const cur = await currentDoubleRound(svc, now);
  return NextResponse.json({
    limit, offset,
    rounds: ((data ?? []) as DoubleRound[]).map((r) => ({
      number: r.round_number,
      resultIndex: r.result_index, resultValue: r.result_value, color: colorOfValue(r.result_value),
      serverSeedHash: r.server_seed_hash,
      revealedServerSeed: r.server_seed,
      bettingOpensAt: r.betting_opens_at, startedAt: r.started_at, rolledAt: r.rolled_at,
    })),
    current: cur ? doubleRoundView(cur, now) : null,
    serverNow: Date.now(),
  });
}
