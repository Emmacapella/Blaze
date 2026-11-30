import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { ensureNextSeed, ensureSeeds, freshSeedPair, readJson, rpcError, wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// Sets the client seed. If any bet exists under the current pair the server
// seed is rotated too (old one revealed) — standard practice; with no bets a
// plain update is enough.
export async function POST(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user } = guard.g;
  const rl = rateLimit(`wager:cseed:${user.id}`, 10, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests", retryAfterSeconds: rl.retryAfterSec }, { status: 429 });
  const body = await readJson(req);
  const raw = typeof body?.clientSeed === "string" ? body.clientSeed.trim() : "";
  if (!/^[\x20-\x7E]{1,64}$/.test(raw)) {
    return NextResponse.json({ error: "Client seed must be 1–64 printable characters" }, { status: 400 });
  }
  await ensureSeeds(svc, user.id);
  // If this call rotates, the new pair is the pre-committed NEXT pair — the
  // one whose hash the player already saw (migration-015).
  const committed = await ensureNextSeed(svc, user.id);
  const { seed, hash } = committed ?? freshSeedPair();
  const { data, error } = await svc.rpc("set_client_seed", { p_user: user.id, p_client_seed: raw, p_new_seed: seed, p_new_hash: hash });
  if (error || !data) return rpcError(error?.message);
  const d = data as { rotated: boolean; revealed?: { server_seed: string; server_seed_hash: string; client_seed: string; bets: number }; active: { server_seed_hash: string; client_seed: string; next_nonce: number } };
  return NextResponse.json({
    rotated: d.rotated,
    revealed: d.revealed ? { serverSeed: d.revealed.server_seed, serverSeedHash: d.revealed.server_seed_hash, clientSeed: d.revealed.client_seed, bets: d.revealed.bets } : null,
    active: { serverSeedHash: d.active.server_seed_hash, clientSeed: d.active.client_seed, nextNonce: d.active.next_nonce },
  });
}
