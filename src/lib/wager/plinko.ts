// Plinko payout tables — pure data + helpers, no I/O, safe to import from
// the client (the board renders the same tables the server pays from).
//
// Multipliers are stored as integer hundredths (100 = 1.00x) so payouts
// never suffer float rounding: payout = min(maxPayout, floor(stake *
// multiplierCents / 100)).
//
// TABLE CONSTRUCTION (Supervisor brief, 30 Nov 2026 — BC.Game repriced to
// Blaze's 3% edge): BC.Game's observed tables for rows 8/12/16 were scaled
// by 0.97/0.98; unobserved rows use the canonical Plinko family shape
// (log-interpolated from the observed tables of the same mode) scaled the
// same way; the CENTRE slot(s) were then adjusted (hundredths — a 0.1 step
// moves EV by ~0.02, wider than the band) so the EXACT expected value
// under Binomial(rows, 1/2) lands in [0.965, 0.970] for every table.
// The 16-row High canvas reading ("1x" at both extremes) was a misread:
// the canonical shape (maximum at the extremes, 1000x) restores its EV to
// BC's 0.98 before scaling, confirming the fix. The 16-row Nightmare
// reading did not check out at any sane extreme (EV 0.755), so that one
// table is built from the family shape like the other unobserved rows.
// Every table is symmetric. Exact EVs (binomial enumeration, rational
// arithmetic) are pinned in scripts/wager/plinko-tables.json and checked
// by scripts/wager/test-plinko.ts. EV range across all 27 tables:
// min 0.965938 (regular 9), max 0.969960 (high 16).

export const PLINKO_MODES = ["regular", "high", "nightmare"] as const;
export type PlinkoMode = (typeof PLINKO_MODES)[number];
export const PLINKO_MIN_ROWS = 8;
export const PLINKO_MAX_ROWS = 16;

export const PLINKO_TABLES_CENTS: Record<PlinkoMode, Record<number, number[]>> = {
  regular: {
    8: [673, 178, 109, 99, 48, 99, 109, 178, 673],
    9: [2039, 251, 109, 90, 71, 71, 90, 109, 251, 2039],
    10: [2341, 374, 137, 108, 92, 40, 92, 108, 137, 374, 2341],
    11: [2350, 464, 149, 110, 97, 72, 72, 97, 110, 149, 464, 2350],
    12: [2490, 587, 173, 119, 110, 97, 43, 97, 110, 119, 173, 587, 2490],
    13: [2513, 688, 188, 129, 116, 100, 71, 71, 100, 116, 129, 188, 688, 2513],
    14: [2572, 801, 206, 142, 120, 108, 99, 44, 99, 108, 120, 142, 206, 801, 2572],
    15: [2623, 913, 222, 153, 124, 115, 104, 69, 69, 104, 115, 124, 153, 222, 913, 2623],
    16: [9898, 990, 297, 158, 139, 119, 109, 99, 38, 99, 109, 119, 139, 158, 297, 990, 9898],
  },
  high: {
    8: [2415, 297, 148, 49, 20, 49, 148, 297, 2415],
    9: [6519, 816, 168, 43, 10, 10, 43, 168, 816, 6519],
    10: [7239, 1468, 312, 75, 16, 10, 16, 75, 312, 1468, 7239],
    11: [8758, 2639, 512, 105, 34, 10, 10, 34, 105, 512, 2639, 8758],
    12: [10927, 4578, 667, 148, 73, 19, 10, 19, 73, 148, 667, 4578, 10927],
    13: [12485, 6913, 789, 264, 123, 35, 14, 14, 35, 123, 264, 789, 6913, 12485],
    14: [14726, 10356, 959, 457, 164, 65, 21, 13, 21, 65, 164, 457, 959, 10356, 14726],
    15: [16596, 14358, 1109, 716, 205, 110, 37, 18, 18, 37, 110, 205, 716, 1109, 14358, 16596],
    16: [98980, 16035, 3761, 891, 297, 148, 49, 20, 10, 20, 49, 148, 297, 891, 3761, 16035, 98980],
  },
  nightmare: {
    8: [3959, 495, 109, 16, 15, 16, 109, 495, 3959],
    9: [11596, 483, 130, 33, 11, 11, 33, 130, 483, 11596],
    10: [15877, 886, 269, 64, 18, 10, 18, 64, 269, 886, 15877],
    11: [20523, 1456, 490, 108, 30, 17, 17, 30, 108, 490, 1456, 20523],
    12: [74235, 1485, 544, 119, 49, 18, 12, 18, 49, 119, 544, 1485, 74235],
    13: [30543, 3193, 942, 291, 114, 35, 24, 24, 35, 114, 291, 942, 3193, 30543],
    14: [35423, 4351, 1065, 460, 165, 61, 37, 20, 37, 61, 165, 460, 1065, 4351, 35423],
    15: [38723, 5470, 1139, 657, 217, 112, 45, 29, 29, 45, 112, 217, 657, 1139, 5470, 38723],
    16: [44800, 7152, 1293, 962, 297, 159, 52, 44, 25, 44, 52, 159, 297, 962, 1293, 7152, 44800],
  },
};

export function isPlinkoMode(v: unknown): v is PlinkoMode {
  return v === "regular" || v === "high" || v === "nightmare";
}

export function isPlinkoRows(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= PLINKO_MIN_ROWS && v <= PLINKO_MAX_ROWS;
}

/** The multiplier table (hundredths) for a mode + rows, L->R. */
export function plinkoTableCents(mode: PlinkoMode, rows: number): number[] {
  return PLINKO_TABLES_CENTS[mode][rows];
}

/** Multiplier (hundredths) paid by a slot index = number of RIGHT bounces. */
export function plinkoMultiplierCents(mode: PlinkoMode, rows: number, slot: number): number {
  return PLINKO_TABLES_CENTS[mode][rows][slot];
}
