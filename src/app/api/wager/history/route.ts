import { NextResponse } from "next/server";
import { advanceBet, availableBalance, betView, wagerGuard, type BetRow } from "@/lib/wager/server";
import type { CrashRound } from "@/lib/wager/rounds";

export const dynamic = "force-dynamic";

// GET /api/wager/history — latest 50 bets with the verification fields.
// Solo games: nonce, client seed, server seed hash, and the revealed server
// seed once rotated out. Shared Crash rounds: the round number plus, once
// that round has crashed, its crash point and revealed round seed — so any
// past bet can be re-checked against its round. A live round's result and
// any unrevealed seed are never included.
export async function GET(req: Request) {
  const arrivedAt = Date.now();
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user, settings } = guard.g;

  // Optional ?game= filter (e.g. ?game=coinflip from the Coin Flip page —
  // the stored game key is coin_flip; accept both spellings).
  const params = new URL(req.url).searchParams;
  const gameParam = params.get("game");
  const gameFilter = gameParam === "coinflip" ? "coin_flip" : gameParam;
  // Paging: default page is the historical latest-50 (in-game "My bets"
  // lists rely on it); the Profile bet-history page walks the complete
  // history with limit/offset. Limit is clamped to 1..100.
  const limitRaw = Number.parseInt(params.get("limit") ?? "", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, limitRaw)) : 50;
  const offsetRaw = Number.parseInt(params.get("offset") ?? "", 10);
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;
  let query = svc.from("bets").select("*").eq("user_id", user.id)
    .order("created_at", { ascending: false }).range(offset, offset + limit - 1);
  if (gameFilter) query = query.eq("game", gameFilter);
  const { data } = await query;
  let bets = (data ?? []) as BetRow[];
  // Finalise any open bet whose outcome point has passed (disconnect case).
  bets = await Promise.all(bets.map((b) => (b.state === "placed" ? advanceBet(svc, b, settings, { nowMs: arrivedAt }) : b)));

  const seedIds = Array.from(new Set(bets.map((b) => b.seed_id).filter((x): x is string => typeof x === "string")));
  const revealed = new Map<string, string | null>();
  if (seedIds.length) {
    const { data: seeds } = await svc.from("user_seeds").select("id, revealed_server_seed").in("id", seedIds);
    for (const s of seeds ?? []) revealed.set(s.id as string, (s.revealed_server_seed as string | null) ?? null);
  }

  // Round verification data for settled Crash bets on crashed rounds.
  const roundIds = Array.from(new Set(bets.map((b) => b.round_id).filter((x): x is number => typeof x === "number")));
  const roundInfo = new Map<number, { crashPoint: number; revealedServerSeed: string | null }>();
  if (roundIds.length) {
    const { data: rounds } = await svc.from("crash_rounds").select("*").in("round_number", roundIds);
    for (const r of (rounds ?? []) as CrashRound[]) {
      if (Date.parse(r.crashed_at) <= arrivedAt) {
        roundInfo.set(r.round_number, { crashPoint: r.crash_cents / 100, revealedServerSeed: r.server_seed });
      }
    }
  }

  const views = bets.map((b) => betView(
    b,
    b.seed_id ? revealed.get(b.seed_id) ?? null : null,
    b.round_id != null ? roundInfo.get(b.round_id) ?? null : null,
  ));
  return NextResponse.json({
    bets: views,
    page: { limit, offset, nextOffset: views.length === limit ? offset + limit : null },
    balance: await availableBalance(svc, user.id),
    limits: { minStake: settings.minStake, maxStake: settings.maxStake, maxPayout: settings.maxPayoutPoints },
  });
}
