// Mines maths + board derivation — pure functions, no I/O. SERVER
// derivation only; the client displays what the server resolved and never
// computes an outcome, and NEVER sees an unrevealed mine position.
//
// GAME (BC.Game Mines model, repriced to Blaze's 3% edge):
//   - 5x5 grid, 25 tiles. The player picks the number of mines (1..24,
//     default 4); gems = 25 - mines. Each safe pick reveals a gem and
//     raises the multiplier; cash out any time after >= 1 safe pick; a
//     mine busts the round (stake lost) and reveals the whole board.
//   - Multiplier after k safe picks, in integer CENTS, floored:
//         multiplierCents(mines, k) = floor(97 * C(25,k) / C(25-mines,k))
//     i.e. 0.97 * C(25,k)/C(25-mines,k) — BC.Game's 0.98 factor repriced
//     by the 0.97 rule. Shape check vs BC.Game (x0.98): 3 mines ->
//     1.11/1.27/1.46/1.69/1.97 (ours 1.10/1.25/1.44/1.67/1.95);
//     10 mines -> 1.63/2.80/4.95/9.08/17.33 (ours 1.61/2.77/4.90/8.98/17.16).
//   - Payout = min(max_payout, floor(stake * multiplierCents / 100)).
//     A safe pick that makes the payout reach the cap auto-cashes at it.
//   - EV BY CONSTRUCTION: the chance of surviving k picks is exactly
//     C(25-mines,k)/C(25,k), the reciprocal of the un-floored multiplier
//     divided by 0.97 — so cashing out after ANY fixed k returns exactly
//     0.97 x stake in expectation before flooring. Flooring to whole
//     cents shaves < 1 cent off the multiplier: e.g. 3 mines k=1 exact
//     110.227c -> 110c (EV 0.9680), k=2 125.974c -> 125c (EV 0.9625),
//     10 mines k=5 exact 1716.154c -> 1716c (EV 0.96991), 24 mines k=1
//     exactly 2425c (EV 0.97000). The edge is therefore >= 3% everywhere,
//     never below it.
//
// FAIRNESS (published mapping — see the in-game Fairness explainer):
//   The board is a Fisher-Yates shuffle of [0..24] driven by the uniform
//   stream of fair.ts for the bet's seed pair + nonce (digest round 0
//   yields r + u1..u6, later rounds yield 8 uniforms each, in that exact
//   order). For i from 24 down to 1: take the next uniform r, compute
//   j = floor(r * (i + 1)), swap tiles i and j. The FIRST `mines` entries
//   of the shuffled array are the mine positions. Positions are derived
//   once, at placement, stored ONLY in the bet's server-side state, and
//   exposed to the client only after the bet settles.
//
// WORKED EXAMPLE (reproduced independently in Node with node:crypto):
//   server_seed = "blaze-doc-example-server-seed"
//                 sha256 = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   client_seed = "blaze-doc-example-client", nonce = 7
//   shuffled array = [22,24,19,9,1,4,15,13,10,11,6,7,2,8,5,12,16,23,18,21,17,0,14,20,3]
//   mines = 4 -> mine positions (first 4) = [22,24,19,9] (sorted: 9,19,22,24)
//   mines = 3 -> mine positions (first 3) = [22,24,19]

import { uniformStream } from "./fair";

export const MIN_MINES = 1;
export const MAX_MINES = 24;
export const DEFAULT_MINES = 4;
export const TILES = 25;

export function isMinesCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= MIN_MINES && v <= MAX_MINES;
}

/** Exact binomial coefficient (values here are far below 2^53). */
export function comb(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  const kk = Math.min(k, n - k);
  let r = 1;
  for (let i = 0; i < kk; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/** Multiplier in integer cents after k safe picks (k = 0 -> 100 = 1.00x). */
export function multiplierCents(mines: number, k: number): number {
  if (!Number.isInteger(k) || k <= 0) return 100;
  return Math.floor((97 * comb(TILES, k)) / comb(TILES - mines, k));
}

/** The shuffled board for a bet, from its stored seeds ONLY. */
export function shuffledBoard(serverSeed: string, clientSeed: string, nonce: number): number[] {
  const a = Array.from({ length: TILES }, (_, i) => i);
  const stream = uniformStream(serverSeed, clientSeed, nonce);
  for (let i = TILES - 1; i >= 1; i--) {
    const r = stream.next().value as number;
    const j = Math.floor(r * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/** Mine positions for a bet: the first `mines` shuffled entries. */
export function minePositions(serverSeed: string, clientSeed: string, nonce: number, mines: number): number[] {
  return shuffledBoard(serverSeed, clientSeed, nonce).slice(0, mines);
}

export type MinesState = {
  mines: number;
  /** SERVER ONLY — never shape this into a response for a placed bet. */
  minePositions: number[];
  picks: number[];
  multiplierCents: number;
  cashoutPoints: number;
};

/** Client-safe live view of a placed bet: picks + multiplier, NO positions. */
export type MinesLive = {
  mines: number;
  gems: number;
  picks: number[];
  multiplierCents: number;
  nextMultiplierCents: number | null;
  cashoutPoints: number;
};

export function initialState(serverSeed: string, clientSeed: string, nonce: number, mines: number): MinesState {
  return {
    mines,
    minePositions: minePositions(serverSeed, clientSeed, nonce, mines),
    picks: [],
    multiplierCents: 100,
    cashoutPoints: 0,
  };
}

export function liveView(state: MinesState): MinesLive {
  const k = state.picks.length;
  const gems = TILES - state.mines;
  return {
    mines: state.mines,
    gems,
    picks: [...state.picks],
    multiplierCents: state.multiplierCents,
    nextMultiplierCents: k < gems ? multiplierCents(state.mines, k + 1) : null,
    cashoutPoints: state.cashoutPoints,
  };
}

/** State after one more safe pick (call only for a tile that is safe). */
export function stateAfterSafePick(state: MinesState, tile: number, stake: number, maxPayout: number): MinesState {
  const picks = [...state.picks, tile];
  const mc = multiplierCents(state.mines, picks.length);
  return {
    ...state,
    picks,
    multiplierCents: mc,
    cashoutPoints: Math.min(maxPayout, Math.floor((stake * mc) / 100)),
  };
}
