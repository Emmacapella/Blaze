// Tower Legend maths — pure functions, no I/O. SERVER derivation only for
// outcomes; this file is also safe to import from the client for DISPLAY
// maths (difficulties and multiplier ladders are public formulas).
//
// MODEL (BC.Game Tower Legend, repriced to Blaze's 3% edge — factor 0.97)
//   A tower of 9 floors, climbed bottom (floor 0) -> top (floor 8), one
//   tile pick per floor. A safe pick advances one floor; a trap busts the
//   bet (stake lost, whole board revealed). Cash out any time after >= 1
//   cleared floor; clearing floor 9 (index 8) auto-cashes.
//   Difficulties (tiles per row / traps per row / safe per row):
//     easy 4/1/3 · medium 3/1/2 · hard 2/1/1 · extreme 3/2/1 · nightmare 4/3/1
//   Multiplier after k cleared floors, in integer CENTS, computed FRESH
//   from k (never compounded step-by-step):
//         multiplierCents(k) = floor(97 * (tiles/safe)^k)
//     e.g. Easy k=1: floor(97*4/3)=129 -> 1.29x; Nightmare k=1: 388 -> 3.88x.
//     (BC.Game uses 0.98: Easy f1 1.30x, Nightmare f1 3.92x.)
//   Payout = min(max_payout, floor(stake * multiplierCents / 100));
//   reaching the payout cap on a step auto-cashes at the cap.
//   EV: P(reach k) = (safe/tiles)^k, so cashing at floor k returns
//   (safe/tiles)^k * 0.97 * (tiles/safe)^k = exactly 0.97 x stake in
//   expectation before cent-flooring (flooring only lowers it slightly).
//
// FAIRNESS (published mapping — mirror of BC.Game's ":row" scheme)
//   For floor f (0-based):
//     digest = HMAC_SHA256(key = server_seed,
//                          message = client_seed + ":" + nonce + ":" + f)
//   Trap tiles are drawn from successive 8-hex slices of the digest:
//     u_i = parseInt(digest[i*8 .. i*8+8), 16) / 2^32
//     tile_i = floor(u_i * tiles)
//   skipping duplicates, until `traps` distinct tiles are collected.
//   If all 8 slices are exhausted first (astronomically rare), continue
//   with digest rounds HMAC(..., client_seed+":"+nonce+":"+f+":"+round)
//   for round = 1, 2, ... in the same slice order.
//   Only the CURRENT floor's traps must stay hidden before a pick: past
//   floors' traps are revealed by play; future floors are never sent to
//   the client before the bet settles (the settled result carries the
//   full board, so any finished tower can be re-derived and verified).
//
// WORKED EXAMPLE (reproduce with any HMAC tool; pinned by
// scripts/wager/test-tower.ts and reproduced independently with Python):
//   server_seed = "blaze-doc-example-server-seed"
//     sha256 = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   client_seed = "blaze-doc-example-client", nonce = 7
//   Floor 0: digest = HMAC(seed, "blaze-doc-example-client:7:0")
//          = 4239c9aeec63a28b623eaf2a037c72e66d01c6dd1a463a39059e6578d264ba77
//     slice 0 "4239c9ae" = 1,111,083,438 -> u0 = 0.258694...
//       Easy (4 tiles): floor(u0*4) = 1 -> traps [1]
//       Medium (3 tiles): floor(u0*3) = 0 -> traps [0]
//       Hard (2 tiles): floor(u0*2) = 0 -> traps [0]
//     slice 1 "ec63a28b" -> u1 = 0.923395...
//       Extreme (3 tiles, 2 traps): [floor(u0*3), floor(u1*3)] = [0, 2]
//     slice 2 "623eaf2a" -> u2 = 0.383768...
//       Nightmare (4 tiles, 3 traps): [1, floor(u1*4)=3, floor(u2*4)=1 dup,
//       slice 3 "037c72e6" u3=0.013617... -> 0] = [1, 3, 0] in draw order.
//   Floor 1: digest = HMAC(seed, "blaze-doc-example-client:7:1")
//          = f213bec3f9005233cb65c41361ed91979663b6fd36461de498f5e7d699e90673

import { hmacDigestForMessage, TWO_32 } from "./fair";

export const TOWER_FLOORS = 9;

export type TowerDifficulty = "easy" | "medium" | "hard" | "extreme" | "nightmare";

export type TowerDiffSpec = { tiles: number; traps: number; safe: number; label: string; emoji: string };

export const TOWER_DIFFICULTIES: Record<TowerDifficulty, TowerDiffSpec> = {
  easy: { tiles: 4, traps: 1, safe: 3, label: "Easy", emoji: "🍎" },
  medium: { tiles: 3, traps: 1, safe: 2, label: "Medium", emoji: "🍉" },
  hard: { tiles: 2, traps: 1, safe: 1, label: "Hard", emoji: "🍌" },
  extreme: { tiles: 3, traps: 2, safe: 1, label: "Extreme", emoji: "🥭" },
  nightmare: { tiles: 4, traps: 3, safe: 1, label: "Nightmare", emoji: "🥝" },
};

export function isTowerDifficulty(v: unknown): v is TowerDifficulty {
  return typeof v === "string" && v in TOWER_DIFFICULTIES;
}

/** Multiplier in integer cents after `k` cleared floors (k=0 -> 100). */
export function multiplierCents(k: number, diff: TowerDifficulty): number {
  if (!Number.isInteger(k) || k <= 0) return 100;
  const s = TOWER_DIFFICULTIES[diff];
  return Math.floor(97 * (s.tiles / s.safe) ** k);
}

export function ladderCents(diff: TowerDifficulty): number[] {
  return Array.from({ length: TOWER_FLOORS }, (_, i) => multiplierCents(i + 1, diff));
}

/** Trap tiles for one floor from its digest — the published mapping. */
export function trapsFromDigest(digest: string, diff: TowerDifficulty, nextDigest?: (round: number) => string): number[] {
  const s = TOWER_DIFFICULTIES[diff];
  const out: number[] = [];
  let d = digest;
  let round = 0;
  for (let i = 0; out.length < s.traps; i++) {
    if (i * 8 + 8 > d.length) {
      if (!nextDigest) break;
      round += 1;
      d = nextDigest(round);
      i = -1;
      continue;
    }
    const u = parseInt(d.slice(i * 8, i * 8 + 8), 16) / TWO_32;
    const tile = Math.floor(u * s.tiles);
    if (!out.includes(tile)) out.push(tile);
  }
  return out;
}

/** Traps for floor `f` of a bet. SERVER ONLY in spirit (needs the seed). */
export function trapsForFloor(serverSeed: string, clientSeed: string, nonce: number, floor: number, diff: TowerDifficulty): number[] {
  const base = `${clientSeed}:${nonce}:${floor}`;
  const digest = hmacDigestForMessage(serverSeed, base);
  return trapsFromDigest(digest, diff, (round) => hmacDigestForMessage(serverSeed, `${base}:${round}`));
}

/** The full board (floors 0..8) — computed only at settlement. */
export function fullBoard(serverSeed: string, clientSeed: string, nonce: number, diff: TowerDifficulty): number[][] {
  return Array.from({ length: TOWER_FLOORS }, (_, f) => trapsForFloor(serverSeed, clientSeed, nonce, f, diff));
}

export type TowerPick = { floor: number; tile: number; traps: number[]; correct: boolean };

export type TowerLive = {
  difficulty: TowerDifficulty;
  tiles: number;
  trapsPerFloor: number;
  cleared: number;
  multiplierCents: number;
  cashoutPoints: number;
  picks: TowerPick[];
  /** Optimistic-concurrency version of the stored live state (Security &
   *  Correctness Review M2): every step write increments it and is guarded
   *  on the version the writer read, so parallel steps cannot overwrite
   *  each other. Rows stored before this field existed read as v = 0. */
  v: number;
};

export function liveState(cleared: number, picks: TowerPick[], stake: number, maxPayout: number, diff: TowerDifficulty, v = 0): TowerLive {
  const mc = multiplierCents(cleared, diff);
  const s = TOWER_DIFFICULTIES[diff];
  return {
    difficulty: diff, tiles: s.tiles, trapsPerFloor: s.traps, cleared,
    multiplierCents: mc,
    cashoutPoints: cleared >= 1 ? Math.min(maxPayout, Math.floor((stake * mc) / 100)) : 0,
    picks,
    v,
  };
}
