import { GROWTH_RATE, crashPointCents } from "./crash";
import { newServerSeed, rForMessage, sha256Hex } from "./fair";

// Shared Crash rounds (BC.Game model) — pure helpers, no I/O.
//
// ROUND PROTOCOL
//   Every round has its own server seed, generated when the round is
//   created (before its betting window opens). sha256(server_seed) is
//   PUBLIC from creation — the commitment. The crash point is:
//     digest = HMAC_SHA256(server_seed, "crash:" + round_number)
//     r      = first 13 hex of digest / 2^52
//     crash  = min(crashMaxCents, max(100, floor(0.97 / (1 - r) * 100)))
//   When the round crashes, the seed is revealed and anyone can
//   recompute the crash point and check sha256(revealed) == the hash
//   that was public before the round started.
//
// SCHEDULE
//   betting window (bettingSeconds) -> flying until crashed_at, where
//   crashed_at = started_at + ln(crash / 100) / GROWTH_RATE seconds.
//   The next round's betting opens the moment the previous round
//   crashes — ALWAYS chained, never restarted at the current time, so
//   the loop's record is continuous even across idle gaps (ensureRounds
//   backfills the missed rounds; they are already crashed by the clock
//   and can never accept bets). Phases are pure functions of the clock —
//   no tick process.

export type CrashRound = {
  round_number: number;
  server_seed: string;
  server_seed_hash: string;
  crash_cents: number;
  betting_opens_at: string;
  started_at: string;
  crashed_at: string;
  // Seed hash chain (migration-030): set only on chained rounds. Optional
  // in the type AND omitted from the insert payload for legacy rounds, so
  // the upsert stays valid before migration-030 has run (the code deploys
  // first). NULL/absent = legacy per-round commitment.
  seed_series_id?: string | null;
  chain_position?: number | null;
};

export type RoundPhase = "betting" | "flying" | "crashed";

export function roundCrashCents(serverSeed: string, roundNumber: number, crashMaxCents: number): number {
  const r = rForMessage(serverSeed, `crash:${roundNumber}`);
  return Math.min(crashMaxCents, crashPointCents(r));
}

/** Flight duration in ms for a crash point (1.00x = instant). */
export function flightMs(crashCents: number): number {
  if (crashCents <= 100) return 0;
  return Math.round((Math.log(crashCents / 100) / GROWTH_RATE) * 1000);
}

export function phaseAt(round: Pick<CrashRound, "started_at" | "crashed_at">, nowMs: number): RoundPhase {
  if (nowMs < Date.parse(round.started_at)) return "betting";
  if (nowMs < Date.parse(round.crashed_at)) return "flying";
  return "crashed";
}

/**
 * Build the insertable row for a new round. `opensMs` is when its betting
 * window opens. With `chainSeed` the seed comes from the pre-committed
 * seed hash chain (seed-chain.ts); without it, a fresh per-round seed is
 * generated exactly as before. The crash derivation is identical either
 * way — only the seed's origin differs.
 */
export function buildRound(
  roundNumber: number, opensMs: number, bettingSeconds: number, crashMaxCents: number,
  chainSeed?: { seed: string; seriesId: string; position: number },
): CrashRound {
  const server_seed = chainSeed?.seed ?? newServerSeed();
  const crash_cents = roundCrashCents(server_seed, roundNumber, crashMaxCents);
  const started = opensMs + bettingSeconds * 1000;
  const row: CrashRound = {
    round_number: roundNumber,
    server_seed,
    server_seed_hash: sha256Hex(server_seed),
    crash_cents,
    betting_opens_at: new Date(opensMs).toISOString(),
    started_at: new Date(started).toISOString(),
    crashed_at: new Date(started + flightMs(crash_cents)).toISOString(),
  };
  if (chainSeed) {
    row.seed_series_id = chainSeed.seriesId;
    row.chain_position = chainSeed.position;
  }
  return row;
}
