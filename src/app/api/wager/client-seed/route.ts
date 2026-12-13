import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { LEGACY_SEED_GAME, ensureNextSeed, ensureSeeds, freshSeedPair, isSeedGame, readJson, rpcError, wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// Sets the client seed FOR ONE GAME (migration-016: per-game pairs). If any
// bet exists under that game's current pair the server seed is rotated too
// (old one revealed) — standard practice; with no bets a plain update is
// enough. Body { game, clientSeed }: game is a seed game key; absent game
// targets the retired legacy pair via the legacy RPC signature, so
// not-yet-updated callers keep working.
export async function POST(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user } = guard.g;
  const rl = await rateLimit(`wager:cseed:${user.id}`, 10, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });
  const body = await readJson(req);
  const rawGame = typeof body?.game === "string" ? body.game : null;
  if (rawGame !== null && !isSeedGame(rawGame)) {
    return NextResponse.json({ error: "Unknown game" }, { status: 400 });
  }
  const game = rawGame ?? LEGACY_SEED_GAME;
  const raw = typeof body?.clientSeed === "string" ? body.clientSeed.trim() : "";
  if (!/^[\x20-\x7E]{1,64}$/.test(raw)) {
    return NextResponse.json({ error: "Client seed must be 1–64 printable characters" }, { status: 400 });
  }
  await ensureSeeds(svc, user.id, game);
  // If this call rotates, the new pair is the pre-committed NEXT pair — the
  // one whose hash the player already saw (migration-015).
  const attempt = async (seed: string, hash: string) => rawGame === null
    ? svc.rpc("set_client_seed", { p_user: user.id, p_client_seed: raw, p_new_seed: seed, p_new_hash: hash })
    : svc.rpc("set_client_seed", { p_user: user.id, p_game: game, p_client_seed: raw, p_new_seed: seed, p_new_hash: hash });
  const committed = await ensureNextSeed(svc, user.id, game);
  const first = committed ?? freshSeedPair();
  let { data, error } = await attempt(first.seed, first.hash);
  if (error?.message?.includes("wager_seed_rotation_conflict")) {
    // Parallel rotation activated the pre-committed seed first
    // (migration-032); retry against the now-active pair's next seed.
    const nextCommitted = await ensureNextSeed(svc, user.id, game);
    const retry = nextCommitted && nextCommitted.hash !== first.hash ? nextCommitted : freshSeedPair();
    ({ data, error } = await attempt(retry.seed, retry.hash));
  }
  if (error || !data) return rpcError(error?.message);
  const d = data as { rotated: boolean; revealed?: { server_seed: string; server_seed_hash: string; client_seed: string; bets: number }; active: { server_seed_hash: string; client_seed: string; next_nonce: number } };
  return NextResponse.json({
    game,
    rotated: d.rotated,
    revealed: d.revealed ? { serverSeed: d.revealed.server_seed, serverSeedHash: d.revealed.server_seed_hash, clientSeed: d.revealed.client_seed, bets: d.revealed.bets } : null,
    active: { serverSeedHash: d.active.server_seed_hash, clientSeed: d.active.client_seed, nextNonce: d.active.next_nonce },
  });
}
