import { NextResponse } from "next/server";
import {
  advanceBet, availableBalance, betView, bettableRound, currentRound, ensureRounds, hiloBetView, roundView, wagerGuard,
  type BetRow,
} from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// GET /api/wager/state?game=crash — the SHARED round view: the round now
// betting/flying (hash commitment only — never its seed or crash point),
// the round a new bet would land on, the recent-crash strip, the caller's
// bets on the live rounds, the current round's public bet feed, balance
// and limits. Touching this endpoint lazily settles every due Crash bet.
export async function GET(req: Request) {
  const arrivedAt = Date.now();
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;
  const game = new URL(req.url).searchParams.get("game");
  // Hi-Lo state: the caller's live round (with its dealt cards, so a
  // page reload resumes exactly where they left off), balance + limits.
  if (game === "hi_lo") {
    const { data: active } = await svc.from("bets").select("*")
      .eq("user_id", user.id).eq("game", "hi_lo").eq("state", "placed")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    return NextResponse.json({
      activeBet: active ? hiloBetView(active as BetRow) : null,
      balance: await availableBalance(svc, user.id),
      limits: { minStake: settings.minStake, maxStake: settings.maxStake, maxPayout: settings.maxPayoutPoints },
      serverNow: Date.now(),
    });
  }
  if (game !== "crash") return NextResponse.json({ error: "Unknown game" }, { status: 400 });

  await ensureRounds(svc, settings);
  const cur = await currentRound(svc, arrivedAt);
  const bet = await bettableRound(svc, arrivedAt);
  if (!cur || !bet) return NextResponse.json({ error: "Rounds unavailable" }, { status: 503 });

  // Lazy settlement sweep: finalise due bets on rounds up to the current
  // one (any player's — a bystander's poll settles an auto-cashout too).
  const { data: due } = await svc.from("bets").select("*")
    .eq("game", "crash").eq("state", "placed").lte("round_id", cur.round_number).limit(60);
  for (const b of (due ?? []) as BetRow[]) {
    await advanceBet(svc, b, settings, { nowMs: arrivedAt });
  }

  const { data: mine } = await svc.from("bets").select("*")
    .eq("user_id", user.id).eq("game", "crash")
    .in("round_id", [cur.round_number, bet.round_number])
    .order("created_at", { ascending: false });

  const { data: recent } = await svc.from("crash_rounds").select("round_number, crash_cents")
    .lte("crashed_at", new Date(arrivedAt).toISOString())
    .order("round_number", { ascending: false }).limit(20);

  const { data: feedRows } = await svc.from("bets")
    .select("stake_points, payout_points, state, result, profiles(display_name)")
    .eq("round_id", cur.round_number).order("created_at", { ascending: false }).limit(30);
  const feed = ((feedRows ?? []) as unknown as Array<{
    stake_points: number; payout_points: number; state: string;
    result: { cashedOutAt?: number | null } | null;
    profiles: { display_name: string } | null;
  }>).map((f) => ({
    name: f.profiles?.display_name ?? "Player",
    stake: f.stake_points, payout: f.payout_points, state: f.state,
    cashedOutAt: f.result?.cashedOutAt ?? null,
  }));

  return NextResponse.json({
    round: roundView(cur, arrivedAt),
    bettable: { number: bet.round_number, startedAt: bet.started_at },
    recentCrashes: ((recent ?? []) as Array<{ round_number: number; crash_cents: number }>)
      .map((r) => ({ number: r.round_number, crashPoint: r.crash_cents / 100 })),
    myBets: ((mine ?? []) as BetRow[]).map((b) => betView(b)),
    feed,
    balance: await availableBalance(svc, user.id),
    limits: { minStake: settings.minStake, maxStake: settings.maxStake, maxPayout: settings.maxPayoutPoints },
    serverNow: Date.now(),
  });
}
