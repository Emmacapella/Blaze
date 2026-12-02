import { newServerSeed, sha256Hex } from "./fair";
import {
  DOUBLE_BETTING_SECONDS, DOUBLE_RESULT_SECONDS, DOUBLE_SPIN_SECONDS,
  DOUBLE_SEGMENTS, doubleResultIndex,
} from "./double";

// Shared Double rounds — pure helpers, no I/O. Mirrors rounds.ts (Crash):
// phases are pure functions of the clock, rounds chain off the previous
// round's rolled moment, and ensureRounds (server.ts) backfills idle
// gaps so the record is continuous and backfilled rounds can never
// accept a bet (their betting window is already closed when created).
//
// SCHEDULE (cycle = 11s)
//   betting_opens_at -> +6s started_at (spin begins, result segment is
//   fixed from creation but only REVEALED to clients from started_at,
//   once betting has closed) -> +4s rolled_at (spin lands) -> +1s result
//   hold -> next round's betting_opens_at.

export type DoubleRound = {
  round_number: number;
  server_seed: string;
  server_seed_hash: string;
  result_index: number;
  result_value: number;
  status: string;
  betting_opens_at: string;
  started_at: string;
  rolled_at: string;
};

export type DoublePhase = "betting" | "spinning" | "rolled";

export function doublePhaseAt(round: Pick<DoubleRound, "started_at" | "rolled_at">, nowMs: number): DoublePhase {
  if (nowMs < Date.parse(round.started_at)) return "betting";
  if (nowMs < Date.parse(round.rolled_at)) return "spinning";
  return "rolled";
}

/** The moment the NEXT round's betting opens (end of the result hold). */
export function nextOpensMs(round: Pick<DoubleRound, "rolled_at">): number {
  return Date.parse(round.rolled_at) + DOUBLE_RESULT_SECONDS * 1000;
}

/** Build the insertable row for a new round. `opensMs` is when betting opens. */
export function buildDoubleRound(roundNumber: number, opensMs: number): DoubleRound {
  const server_seed = newServerSeed();
  const result_index = doubleResultIndex(server_seed, roundNumber);
  const started = opensMs + DOUBLE_BETTING_SECONDS * 1000;
  const rolled = started + DOUBLE_SPIN_SECONDS * 1000;
  return {
    round_number: roundNumber,
    server_seed,
    server_seed_hash: sha256Hex(server_seed),
    result_index,
    result_value: DOUBLE_SEGMENTS[result_index],
    status: "betting",
    betting_opens_at: new Date(opensMs).toISOString(),
    started_at: new Date(started).toISOString(),
    rolled_at: new Date(rolled).toISOString(),
  };
}
