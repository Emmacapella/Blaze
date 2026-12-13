import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { LEGACY_SEED_GAME, ensureNextSeed, ensureSeeds, freshSeedPair, isSeedGame, readJson, rpcError, wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// Reveals the old server seed and activates the pre-committed NEXT pair
// (migration-015: the hash of this pair was already shown to the player in
// the Seed Setting sheet) — FOR ONE GAME ONLY (migration-016: per-game
// pairs). Other games' pairs, hashes and nonces are untouched, and an open
// bet in another game neither blocks nor is disturbed. Refused while a round
// is live IN THIS GAME — rotate_seed raises wager_round_active, so an
// unsettled bet always finishes on the pair it started with; the new pair
// applies to new bets only.
//
// JSON body { game, clientSeed }: game is a seed game key (dice, limbo,
// plinko, wheel, coin_flip, hi_lo, mines, hash_dice, keno, tower_legend);
// absent game targets the retired legacy pair via the legacy RPC signature,
// so not-yet-updated game panels (which POST {}) keep working. clientSeed is
// the client seed for the NEW pair (Seed Setting sheet): a customised client
// seed must be at least 10 characters (BC.Game rule), printable, max 64;
// absent/empty keeps the current client seed.
export async function POST(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user } = guard.g;
  const rl = await rateLimit(`wager:rotate:${user.id}`, 10, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });
  const body = await readJson(req);
  const rawGame = typeof body?.game === "string" ? body.game : null;
  if (rawGame !== null && !isSeedGame(rawGame)) {
    return NextResponse.json({ error: "Unknown game" }, { status: 400 });
  }
  const game = rawGame ?? LEGACY_SEED_GAME;
  let clientSeed: string | null = null;
  if (typeof body?.clientSeed === "string" && body.clientSeed.trim().length > 0) {
    const raw = body.clientSeed.trim();
    if (!/^[\x20-\x7E]{10,64}$/.test(raw)) {
      return NextResponse.json({ error: "Client seed must be at least 10 characters (max 64, printable characters only)" }, { status: 400 });
    }
    clientSeed = raw;
  }
  await ensureSeeds(svc, user.id, game);
  const attempt = async (seed: string, hash: string) => rawGame === null
    ? svc.rpc("rotate_seed", { p_user: user.id, p_new_seed: seed, p_new_hash: hash, p_client_seed: clientSeed })
    : svc.rpc("rotate_seed", { p_user: user.id, p_game: game, p_new_seed: seed, p_new_hash: hash, p_client_seed: clientSeed });
  const committed = await ensureNextSeed(svc, user.id, game);
  const first = committed ?? freshSeedPair();
  let { data, error } = await attempt(first.seed, first.hash);
  if (error?.message?.includes("wager_seed_rotation_conflict")) {
    // A parallel rotation won and activated the pre-committed seed we
    // were about to reuse (migration-032 refuses to reveal/reinsert
    // it). Rotate the now-active pair with its own next commitment.
    const nextCommitted = await ensureNextSeed(svc, user.id, game);
    const retry = nextCommitted && nextCommitted.hash !== first.hash ? nextCommitted : freshSeedPair();
    ({ data, error } = await attempt(retry.seed, retry.hash));
  }
  if (error || !data) return rpcError(error?.message);
  const d = data as { revealed: { server_seed: string; server_seed_hash: string; client_seed: string; bets: number }; active: { server_seed_hash: string; client_seed: string; next_nonce: number } };
  const next = await ensureNextSeed(svc, user.id, game);
  return NextResponse.json({
    game,
    revealed: { serverSeed: d.revealed.server_seed, serverSeedHash: d.revealed.server_seed_hash, clientSeed: d.revealed.client_seed, bets: d.revealed.bets },
    active: { serverSeedHash: d.active.server_seed_hash, clientSeed: d.active.client_seed, nextNonce: d.active.next_nonce },
    nextServerSeedHash: next?.hash ?? null,
  });
}
