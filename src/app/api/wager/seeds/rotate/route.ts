import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { ensureNextSeed, ensureSeeds, freshSeedPair, readJson, rpcError, wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// Reveals the old server seed and activates the pre-committed NEXT pair
// (migration-015: the hash of this pair was already shown to the player in
// the Seed Setting sheet). Refused while a round is live — rotate_seed
// raises wager_round_active, so an unsettled bet always finishes on the pair
// it started with; the new pair applies to new bets only.
//
// Optional JSON body { clientSeed }: the client seed for the NEW pair
// (Seed Setting sheet). A customised client seed must be at least 10
// characters (BC.Game rule), printable, max 64. Absent/empty keeps the
// current client seed — existing game panels POST {} and are unaffected.
export async function POST(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user } = guard.g;
  const rl = rateLimit(`wager:rotate:${user.id}`, 10, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });
  const body = await readJson(req);
  let clientSeed: string | null = null;
  if (typeof body?.clientSeed === "string" && body.clientSeed.trim().length > 0) {
    const raw = body.clientSeed.trim();
    if (!/^[\x20-\x7E]{10,64}$/.test(raw)) {
      return NextResponse.json({ error: "Client seed must be at least 10 characters (max 64, printable characters only)" }, { status: 400 });
    }
    clientSeed = raw;
  }
  await ensureSeeds(svc, user.id);
  const committed = await ensureNextSeed(svc, user.id);
  const { seed, hash } = committed ?? freshSeedPair();
  const { data, error } = await svc.rpc("rotate_seed", { p_user: user.id, p_new_seed: seed, p_new_hash: hash, p_client_seed: clientSeed });
  if (error || !data) return rpcError(error?.message);
  const d = data as { revealed: { server_seed: string; server_seed_hash: string; client_seed: string; bets: number }; active: { server_seed_hash: string; client_seed: string; next_nonce: number } };
  const next = await ensureNextSeed(svc, user.id);
  return NextResponse.json({
    revealed: { serverSeed: d.revealed.server_seed, serverSeedHash: d.revealed.server_seed_hash, clientSeed: d.revealed.client_seed, bets: d.revealed.bets },
    active: { serverSeedHash: d.active.server_seed_hash, clientSeed: d.active.client_seed, nextNonce: d.active.next_nonce },
    nextServerSeedHash: next?.hash ?? null,
  });
}
