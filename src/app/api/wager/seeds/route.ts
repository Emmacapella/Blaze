import { NextResponse } from "next/server";
import { ensureNextSeed, ensureSeeds, wagerGuard } from "@/lib/wager/server";

export const dynamic = "force-dynamic";

// Active seed pair for the signed-in player. The server seed itself is never
// returned while active — only its SHA-256 hash. Also returns the hash of the
// pre-committed NEXT server seed (migration-015) for the Seed Setting sheet;
// null until that migration runs.
export async function GET(req: Request) {
  const guard = await wagerGuard(req, { allowWhenDisabled: true });
  if (!guard.ok) return guard.res;
  const { svc, user } = guard.g;
  const seed = await ensureSeeds(svc, user.id);
  const next = await ensureNextSeed(svc, user.id);
  const { data: last } = await svc.from("user_seeds")
    .select("revealed_server_seed, server_seed_hash, client_seed, next_nonce")
    .eq("user_id", user.id).eq("active", false)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  return NextResponse.json({
    serverSeedHash: seed.server_seed_hash,
    clientSeed: seed.client_seed,
    nextNonce: seed.next_nonce,
    nextServerSeedHash: next?.hash ?? null,
    lastRevealed: last
      ? { serverSeed: last.revealed_server_seed, serverSeedHash: last.server_seed_hash, clientSeed: last.client_seed, bets: last.next_nonce }
      : null,
  });
}
