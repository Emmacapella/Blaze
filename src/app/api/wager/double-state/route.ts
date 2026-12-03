import { NextResponse } from "next/server";
import {
  advanceBet, availableBalance, betView, currentDoubleRound, doubleRoundView, ensureDoubleRounds, wagerGuard,
  type BetRow,
} from "@/lib/wager/server";
import { DOUBLE_SEGMENTS, colorOfValue } from "@/lib/wager/double";
import { testUserIds } from "@/lib/test-accounts";

export const dynamic = "force-dynamic";

// GET /api/wager/double-state — the SHARED Double round view: the round
// now betting / spinning / rolled (hash commitment only; the result
// segment is included only from started_at, once betting has closed),
// the open round's public bet feed grouped by colour with per-colour
// totals, previous results, the caller's bet on the live round, balance
// and limits. Touching this endpoint lazily settles every due Double bet.
export async function GET(req: Request) {
  const arrivedAt = Date.now();
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;

  await ensureDoubleRounds(svc);
  const cur = await currentDoubleRound(svc, arrivedAt);
  if (!cur) return NextResponse.json({ error: "Rounds unavailable" }, { status: 503 });

  // Lazy settlement sweep for every due Double bet (any player's).
  const { data: due } = await svc.from("bets").select("*")
    .eq("game", "double").eq("state", "placed").lte("double_round_id", cur.round_number).limit(60);
  for (const b of (due ?? []) as BetRow[]) {
    await advanceBet(svc, b, settings, { nowMs: arrivedAt });
  }

  const { data: mine } = await svc.from("bets").select("*")
    .eq("user_id", user.id).eq("game", "double").eq("double_round_id", cur.round_number)
    .order("created_at", { ascending: false }).limit(1);

  const { data: recent } = await svc.from("double_rounds")
    .select("round_number, result_index, result_value, server_seed_hash")
    .lte("rolled_at", new Date(arrivedAt).toISOString())
    .order("round_number", { ascending: false }).limit(20);

  const { data: feedRows } = await svc.from("bets")
    .select("user_id, stake_points, payout_points, state, params, profiles(display_name)")
    .eq("game", "double").eq("double_round_id", cur.round_number)
    .order("created_at", { ascending: false }).limit(100);
  type FeedRow = { user_id: string; stake_points: number; payout_points: number; state: string; params: { color?: string } | null; profiles: { display_name: string } | null };
  // The public feed hides internal/test accounts (migration-020) at read
  // time — their stakes also leave the public per-colour totals below,
  // which are computed from this filtered feed. The caller's own bet
  // (myBet) is never filtered.
  const testIds = await testUserIds(svc);
  const feed = ((feedRows ?? []) as unknown as FeedRow[]).filter((f) => !testIds.has(f.user_id)).map((f) => ({
    name: f.profiles?.display_name ?? "Player",
    stake: f.stake_points, payout: f.payout_points, state: f.state,
    color: f.params?.color ?? null,
  }));
  const totals = { red: 0, black: 0, diamond: 0, count: feed.length };
  for (const f of feed) {
    if (f.color === "red" || f.color === "black" || f.color === "diamond") totals[f.color] += f.stake;
  }

  return NextResponse.json({
    round: doubleRoundView(cur, arrivedAt),
    segments: [...DOUBLE_SEGMENTS],
    feed, totals,
    previous: ((recent ?? []) as Array<{ round_number: number; result_index: number; result_value: number; server_seed_hash: string }>)
      .map((r) => ({
        number: r.round_number, resultIndex: r.result_index, resultValue: r.result_value,
        color: colorOfValue(r.result_value), serverSeedHash: r.server_seed_hash,
      })),
    myBet: ((mine ?? []) as BetRow[])[0] ? betView(((mine ?? []) as BetRow[])[0]) : null,
    balance: await availableBalance(svc, user.id),
    limits: { minStake: settings.minStake, maxStake: settings.maxStake, maxPayout: settings.maxPayoutPoints },
    serverNow: Date.now(),
  });
}
