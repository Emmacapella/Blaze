import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { ensureSeeds, freshSeedPair, rpcError, wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// Reveals the old server seed and activates a fresh pair. Refused while a
// round is live (the live round's outcome still depends on the old seed).
export async function POST(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user } = guard.g;
  const rl = rateLimit(`wager:rotate:${user.id}`, 10, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });
  await ensureSeeds(svc, user.id);
  const { seed, hash } = freshSeedPair();
  const { data, error } = await svc.rpc("rotate_seed", { p_user: user.id, p_new_seed: seed, p_new_hash: hash, p_client_seed: null });
  if (error || !data) return rpcError(error?.message);
  const d = data as { revealed: { server_seed: string; server_seed_hash: string; client_seed: string; bets: number }; active: { server_seed_hash: string; client_seed: string; next_nonce: number } };
  return NextResponse.json({
    revealed: { serverSeed: d.revealed.server_seed, serverSeedHash: d.revealed.server_seed_hash, clientSeed: d.revealed.client_seed, bets: d.revealed.bets },
    active: { serverSeedHash: d.active.server_seed_hash, clientSeed: d.active.client_seed, nextNonce: d.active.next_nonce },
  });
}
