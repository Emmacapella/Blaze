import { NextResponse } from "next/server";
import { LEGACY_SEED_GAME, ensureNextSeed, ensureSeeds, isSeedGame, wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// Active seed pair for the signed-in player, FOR ONE GAME (migration-016:
// per-game pairs). Pass ?game=<seed game key> — dice, limbo, plinko, wheel,
// coin_flip, hi_lo, mines, hash_dice, keno, tower_legend. With no game, the
// retired legacy pair is returned so not-yet-updated callers keep working.
// The server seed itself is never returned while active — only its SHA-256
// hash. Also returns the hash of the pre-committed NEXT server seed
// (migration-015) for the Seed Setting sheet; null until that migration runs.
export async function GET(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user } = guard.g;
  const rawGame = new URL(req.url).searchParams.get("game");
  if (rawGame !== null && !isSeedGame(rawGame)) {
    return NextResponse.json({ error: "Unknown game" }, { status: 400 });
  }
  const game = rawGame ?? LEGACY_SEED_GAME;
  const seed = await ensureSeeds(svc, user.id, game);
  const next = await ensureNextSeed(svc, user.id, game);
  const { data: last } = await svc.from("user_seeds")
    .select("revealed_server_seed, server_seed_hash, client_seed, next_nonce")
    .eq("user_id", user.id).eq("active", false).eq("game", game)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  return NextResponse.json({
    game,
    serverSeedHash: seed.server_seed_hash,
    clientSeed: seed.client_seed,
    nextNonce: seed.next_nonce,
    nextServerSeedHash: next?.hash ?? null,
    lastRevealed: last
      ? { serverSeed: last.revealed_server_seed, serverSeedHash: last.server_seed_hash, clientSeed: last.client_seed, bets: last.next_nonce }
      : null,
  });
}
