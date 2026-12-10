// Client-side bet verification — Part 34 (/verify).
//
// EVERY function here runs in the player's own browser with WebCrypto.
// Nothing is sent to the Blaze server: the player pastes a REVEALED server
// seed (revealed when a Crash/Double round ends, or when they rotate their
// seed pair) and this file recomputes the outcome locally, plus the seed's
// SHA-256 so they can match it against the hash shown BEFORE the bet.
//
// Each calculator mirrors its production engine EXACTLY:
//   fair.ts      — HMAC_SHA256(server, "client:nonce"), r = first 13 hex / 2^52,
//                  uniform stream (r, then 8-hex windows from offset 13 of
//                  digest 0, then rounds "client:nonce:k" from offset 0)
//   crash.ts / rounds.ts — crash = min(1000x cap, max(1.00, floor(0.97/(1-r)*100)/100)),
//                  shared rounds use message "crash:" + round_number
//   dice.ts      — roll10001 = floor(int32(digest[0..8))/2^32 * 10001), roll = /100
//   limbo.ts     — result = max(1.00, floor(0.97/(1-r)*100)/100)
//   coinflip.ts  — per-step digest HMAC(server, "client:nonce:round"),
//                  first 8 hex < 2^31 -> heads, else tails
//   hilo.ts      — card(round): round 0 message "client:nonce", round k>=1
//                  "client:nonce:k"; rank = floor(u*13), suit = floor(u2*4)
//   wheel.ts     — position = min(segments, floor(u*segments)+1) with u from
//                  the first 8 hex; payout = wheelLayout(segments, risk)[index]
//   plinko.ts    — HMAC_SHA512(server, "client:nonce"), 8-hex groups, <0.5 -> L
//   mines.ts     — Fisher-Yates shuffle of [0..24] on the uniform stream,
//                  first `mines` entries are the mine positions
//   keno.ts      — Fisher-Yates shuffle of [1..40] on the uniform stream,
//                  first 10 entries are the draw
//   tower.ts     — per floor f: HMAC(server, "client:nonce:f"), trap tiles
//                  from successive 8-hex slices, skipping duplicates
//   hashdice.ts  — HMAC_SHA512, 5-hex windows, first value < 1,000,000 wins,
//                  roll = value % 100000
//   double.ts    — HMAC(server, "double:" + round), u = first 13 hex / 2^52,
//                  index = floor(u * 15) into DOUBLE_SEGMENTS
//
// Worked examples for every game are pinned in scripts/wager/test-*.ts and
// in each game's fairness explainer; the /verify page's "worked example"
// buttons load those exact inputs.

export type VerifyGameId =
  | "crash" | "dice" | "limbo" | "coin_flip" | "hi_lo" | "wheel"
  | "plinko" | "mines" | "keno" | "tower" | "hash_dice" | "double";

export type PlinkoMode = "regular" | "high" | "nightmare";
export type WheelRisk = "low" | "medium" | "high";
export type TowerDifficulty = "easy" | "medium" | "hard" | "extreme" | "nightmare";

export type VerifyInputs = {
  serverSeed: string;
  clientSeed: string;
  nonce: number;
  roundNumber: number; // crash / double
  mines: number; // mines
  plinkoRows: number;
  plinkoMode: PlinkoMode;
  wheelSegments: number;
  wheelRisk: WheelRisk;
  towerDifficulty: TowerDifficulty;
};

export type VerifyResult = {
  /** SHA-256 of the server seed — compare with the hash shown before the bet. */
  seedHash: string;
  /** The main HMAC digest used (hex), where a single digest decides the bet. */
  digest: string | null;
  /** Big outcome line, in the game's own terms. */
  headline: string;
  /** Label/value rows explaining the recomputation. */
  rows: { label: string; value: string }[];
  /** Mines only: mine tile indices (0..24, row-major 5x5). */
  minePositions?: number[];
  /** Keno only: the 10 drawn numbers. */
  kenoDraw?: number[];
  /** Tower only: trap tiles per floor, floors 0..8. */
  towerBoard?: number[][];
  /** Coin Flip / Hi-Lo / Plinko sequence display. */
  sequence?: { label: string; value: string }[];
};

// ---------- WebCrypto primitives ----------

const enc = (s: string) => new TextEncoder().encode(s);

function hexOf(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(input: string): Promise<string> {
  return hexOf(await crypto.subtle.digest("SHA-256", enc(input)));
}

async function hmacHex(hash: "SHA-256" | "SHA-512", key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc(key), { name: "HMAC", hash }, false, ["sign"]);
  return hexOf(await crypto.subtle.sign("HMAC", k, enc(message)));
}

/** HMAC_SHA256(serverSeed, message) — free-form message (crash:/double: rounds). */
export const hmac256ForMessage = (serverSeed: string, message: string) => hmacHex("SHA-256", serverSeed, message);

/** HMAC_SHA256(serverSeed, "client:nonce") or "client:nonce:round" (fair.ts hmacDigest). */
export function hmac256(serverSeed: string, clientSeed: string, nonce: number, round = 0): Promise<string> {
  return hmac256ForMessage(serverSeed, round === 0 ? `${clientSeed}:${nonce}` : `${clientSeed}:${nonce}:${round}`);
}

/** HMAC_SHA512(serverSeed, "client:nonce") — Hash Dice + Plinko. */
export const hmac512 = (serverSeed: string, clientSeed: string, nonce: number) =>
  hmacHex("SHA-512", serverSeed, `${clientSeed}:${nonce}`);

const TWO_52 = 2 ** 52;
const TWO_32 = 2 ** 32;

/** First uniform r in [0,1) from a digest (13 hex chars = 52 bits). */
export const rFromDigest = (digest: string): number => parseInt(digest.slice(0, 13), 16) / TWO_52;

/**
 * fair.ts uniformStream(), materialised: r from digest 0, then the 8-hex
 * windows of digest 0 starting at offset 13, then rounds k >= 1
 * ("client:nonce:k") with windows from offset 0 — in that exact order.
 */
export async function uniforms(serverSeed: string, clientSeed: string, nonce: number, count: number): Promise<number[]> {
  const out: number[] = [];
  const d0 = await hmac256(serverSeed, clientSeed, nonce, 0);
  out.push(rFromDigest(d0));
  for (let i = 13; i + 8 <= 61; i += 8) out.push(parseInt(d0.slice(i, i + 8), 16) / TWO_32);
  for (let round = 1; out.length < count; round++) {
    const d = await hmac256(serverSeed, clientSeed, nonce, round);
    for (let i = 0; i + 8 <= 64; i += 8) out.push(parseInt(d.slice(i, i + 8), 16) / TWO_32);
  }
  return out.slice(0, count);
}

const fmtX = (cents: number) => `${(cents / 100).toFixed(2)}×`;
/** crash.ts / limbo.ts shared formula, integer cents. */
const crashCents = (r: number) => Math.max(100, Math.floor((0.97 / (1 - r)) * 100));

// ---------- Plinko tables (copied verbatim from plinko.ts, integer cents) ----------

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

// ---------- Wheel layout (copied from wheel.ts: counts, payouts, interleave) ----------

const WHEEL_LOW_COUNTS: Record<number, number[]> = {
  10: [2, 7, 1], 11: [3, 4, 4], 12: [3, 6, 3], 13: [3, 7, 3], 14: [3, 9, 2],
  15: [3, 11, 1], 16: [3, 12, 1], 17: [4, 9, 4], 18: [4, 11, 3], 19: [4, 12, 3],
  20: [4, 14, 2], 21: [4, 16, 1], 22: [5, 12, 5], 23: [5, 14, 4], 24: [5, 16, 3],
  25: [5, 18, 2], 26: [5, 19, 2], 27: [5, 21, 1], 28: [6, 18, 4], 29: [6, 19, 4],
  30: [6, 21, 3], 31: [6, 23, 2], 32: [6, 24, 2], 33: [6, 26, 1], 34: [7, 23, 4],
  35: [7, 24, 4], 36: [7, 26, 3], 37: [7, 28, 2], 38: [7, 29, 2], 39: [7, 31, 1],
  40: [8, 28, 4], 41: [8, 29, 4], 42: [8, 31, 3], 43: [8, 33, 2], 44: [10, 24, 10],
  45: [8, 36, 1], 46: [9, 33, 4], 47: [12, 19, 16], 48: [9, 36, 3], 49: [9, 38, 2],
  50: [9, 40, 1],
};

const WHEEL_MEDIUM_COUNTS: Record<number, number[]> = {
  10: [5, 3, 1, 1, 0], 11: [5, 3, 3, 0, 0], 12: [8, 1, 1, 1, 1], 13: [6, 5, 1, 1, 0],
  14: [7, 3, 3, 1, 0], 15: [9, 3, 1, 1, 1], 16: [7, 7, 1, 1, 0], 17: [10, 3, 2, 1, 1],
  18: [10, 5, 1, 1, 1], 19: [11, 3, 3, 1, 1], 20: [12, 3, 2, 2, 1], 21: [11, 7, 1, 1, 1],
  22: [13, 3, 3, 2, 1], 23: [13, 5, 2, 2, 1], 24: [13, 5, 4, 1, 1], 25: [16, 3, 2, 2, 2],
  26: [14, 5, 5, 1, 1], 27: [17, 3, 3, 2, 2], 28: [17, 5, 2, 2, 2], 29: [16, 5, 5, 2, 1],
  30: [19, 3, 3, 3, 2], 31: [18, 7, 2, 2, 2], 32: [19, 5, 4, 2, 2], 33: [20, 5, 3, 3, 2],
  34: [20, 5, 5, 2, 2], 35: [23, 3, 3, 3, 3], 36: [21, 7, 3, 3, 2], 37: [22, 5, 5, 3, 2],
  38: [24, 5, 3, 3, 3], 39: [22, 7, 6, 2, 2], 40: [25, 5, 4, 3, 3], 41: [25, 7, 3, 3, 3],
  42: [26, 5, 5, 3, 3], 43: [27, 5, 4, 4, 3], 44: [26, 9, 3, 3, 3], 45: [28, 5, 5, 4, 3],
  46: [28, 7, 4, 4, 3], 47: [28, 7, 6, 3, 3], 48: [31, 5, 4, 4, 4], 49: [29, 7, 7, 3, 3],
  50: [32, 5, 5, 4, 4],
};

export function wheelPayoutsCents(risk: WheelRisk, segments: number): number[] {
  if (risk === "low") return [0, 117, 146];
  if (risk === "medium") return [0, 146, 195, 293, 489];
  return [0, segments * 97];
}

export function wheelCounts(risk: WheelRisk, segments: number): number[] {
  if (risk === "low") return [...(WHEEL_LOW_COUNTS[segments] ?? [])];
  if (risk === "medium") return [...(WHEEL_MEDIUM_COUNTS[segments] ?? [])];
  return [segments - 1, 1];
}

/** wheel.ts wheelLayout(): tiers interleaved by largest deficit, in wheel order. */
export function wheelLayout(segments: number, risk: WheelRisk): number[] {
  const counts = wheelCounts(risk, segments);
  const tiers = wheelPayoutsCents(risk, segments);
  const placed = counts.map(() => 0);
  const out: number[] = [];
  for (let pos = 0; pos < segments; pos++) {
    let bestTier = 0;
    let bestDeficit = -Infinity;
    for (let t = 0; t < counts.length; t++) {
      if (counts[t] === 0) continue;
      const deficit = (counts[t] * (pos + 1)) / segments - placed[t];
      if (deficit > bestDeficit + 1e-12) { bestDeficit = deficit; bestTier = t; }
    }
    out.push(tiers[bestTier]);
    placed[bestTier]++;
  }
  return out;
}

// ---------- Tower difficulties (tower.ts) ----------

export const TOWER_DIFFICULTIES: Record<TowerDifficulty, { tiles: number; traps: number; safe: number; label: string }> = {
  easy: { tiles: 4, traps: 1, safe: 3, label: "Easy" },
  medium: { tiles: 3, traps: 1, safe: 2, label: "Medium" },
  hard: { tiles: 2, traps: 1, safe: 1, label: "Hard" },
  extreme: { tiles: 3, traps: 2, safe: 1, label: "Extreme" },
  nightmare: { tiles: 4, traps: 3, safe: 1, label: "Nightmare" },
};

// ---------- Double segments (double.ts) ----------

export const DOUBLE_SEGMENTS = [1, 14, 2, 13, 3, 12, 4, 0, 11, 5, 10, 6, 9, 7, 8];

// ---------- Per-game verification ----------

export async function verifyGame(game: VerifyGameId, inp: VerifyInputs): Promise<VerifyResult> {
  const serverSeed = inp.serverSeed.trim();
  const clientSeed = inp.clientSeed.trim();
  const seedHash = await sha256Hex(serverSeed);
  const base = { seedHash };

  if (game === "crash") {
    const digest = await hmac256ForMessage(serverSeed, `crash:${inp.roundNumber}`);
    const r = rFromDigest(digest);
    const cents = Math.min(100_000, crashCents(r)); // rounds.ts cap: crashMaxCents (default 1000.00x)
    return { ...base, digest, headline: `Crashed at ${fmtX(cents)}`,
      rows: [
        { label: "Message", value: `crash:${inp.roundNumber}` },
        { label: "r (first 13 hex ÷ 2^52)", value: String(r) },
        { label: "Crash point", value: fmtX(cents) },
      ] };
  }

  if (game === "double") {
    const digest = await hmac256ForMessage(serverSeed, `double:${inp.roundNumber}`);
    const u = rFromDigest(digest);
    const index = Math.min(14, Math.floor(u * 15));
    const value = DOUBLE_SEGMENTS[index];
    const color = value === 0 ? "💎 Diamond (pays 14×)" : value <= 7 ? `Red — ${value} (pays 2×)` : `Black — ${value} (pays 2×)`;
    return { ...base, digest, headline: `Index ${index} → ${value === 0 ? "💎 Diamond" : value}`,
      rows: [
        { label: "Message", value: `double:${inp.roundNumber}` },
        { label: "u (first 13 hex ÷ 2^52)", value: String(u) },
        { label: "Segment index", value: String(index) },
        { label: "Winning symbol", value: color },
      ] };
  }

  if (game === "dice") {
    const digest = await hmac256(serverSeed, clientSeed, inp.nonce);
    const roll10001 = Math.floor((parseInt(digest.slice(0, 8), 16) / TWO_32) * 10001);
    return { ...base, digest, headline: `Roll ${(roll10001 / 100).toFixed(2)}`,
      rows: [
        { label: "First 8 hex", value: digest.slice(0, 8) },
        { label: "roll10001", value: String(roll10001) },
        { label: "Roll (0.00–100.00)", value: (roll10001 / 100).toFixed(2) },
      ] };
  }

  if (game === "limbo") {
    const digest = await hmac256(serverSeed, clientSeed, inp.nonce);
    const r = rFromDigest(digest);
    const cents = crashCents(r);
    return { ...base, digest, headline: `Rolled ${fmtX(cents)}`,
      rows: [
        { label: "X (first 13 hex ÷ 2^52)", value: String(r) },
        { label: "Result multiplier", value: fmtX(cents) },
      ] };
  }

  if (game === "hash_dice") {
    const digest = await hmac512(serverSeed, clientSeed, inp.nonce);
    let roll: number | null = null;
    let windowUsed = "";
    for (let i = 0; i < 25; i++) {
      const v = parseInt(digest.slice(i * 5, i * 5 + 5), 16);
      if (Number.isFinite(v) && v < 1_000_000) { roll = v % 100_000; windowUsed = `window ${i} "${digest.slice(i * 5, i * 5 + 5)}" = ${v}`; break; }
    }
    if (roll === null) { roll = parseInt(digest.slice(125, 128), 16) % 100_000; windowUsed = "all 25 windows ≥ 1,000,000 — final 3 hex used"; }
    return { ...base, digest, headline: `Roll ${String(roll).padStart(5, "0")}`,
      rows: [
        { label: "Deciding window", value: windowUsed },
        { label: "Roll (0–99999)", value: String(roll) },
        { label: "Reel display", value: String(roll).padStart(5, "0") },
      ] };
  }

  if (game === "coin_flip") {
    const sequence: { label: string; value: string }[] = [];
    for (let round = 0; round < 10; round++) {
      // coinflip.ts flipFor(): message is "client:nonce:round" for EVERY round, including 0.
      const digest = await hmac256ForMessage(serverSeed, `${clientSeed}:${inp.nonce}:${round}`);
      const v = parseInt(digest.slice(0, 8), 16);
      sequence.push({ label: `Flip ${round + 1} (round ${round})`, value: `${v < 2 ** 31 ? "🪙 Heads" : "Tails"} — digest ${digest.slice(0, 8)}…` });
    }
    return { ...base, digest: null, headline: `First flip: ${sequence[0].value.split(" — ")[0]}`,
      rows: [{ label: "Series multiplier after n correct calls", value: "97 × 2^n cents (n=1 → 1.94×, n=3 → 7.76×)" }],
      sequence };
  }

  if (game === "hi_lo") {
    const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
    const SUITS = ["♠", "♥", "♦", "♣"];
    const sequence: { label: string; value: string }[] = [];
    for (let round = 0; round < 25; round++) {
      // hilo.ts drawCard(): hmacDigest(round) — round 0 has NO ":0" suffix.
      // Rounds are DRAW indices: the deal is draw 0 and EVERY step the
      // player takes (guess or skip) consumes exactly one more draw, so
      // the n-th card the player ever saw in the round is draw n here.
      const digest = await hmac256(serverSeed, clientSeed, inp.nonce, round);
      const rank = Math.floor((parseInt(digest.slice(0, 8), 16) / TWO_32) * 13);
      const suit = Math.floor((parseInt(digest.slice(8, 16), 16) / TWO_32) * 4);
      sequence.push({ label: `Draw ${round + 1} (round ${round})`, value: `${RANKS[rank]}${SUITS[suit]}` });
    }
    return { ...base, digest: null, headline: `First card: ${sequence[0].value}`,
      rows: [{ label: "How draws map to play", value: "Draw 1 is the dealt card. Each guess reveals the next draw as the new card; each skip also consumes the next draw and replaces the current card with it. So the cards you saw, in order, are exactly draws 1, 2, 3, … below." }],
      sequence };
  }

  if (game === "wheel") {
    const segments = Math.min(50, Math.max(10, Math.floor(inp.wheelSegments) || 20));
    const digest = await hmac256(serverSeed, clientSeed, inp.nonce);
    const u = parseInt(digest.slice(0, 8), 16) / TWO_32;
    const position = Math.min(segments, Math.floor(u * segments) + 1); // 1-indexed, wheel.ts
    const index = position - 1;
    const layout = wheelLayout(segments, inp.wheelRisk);
    const cents = layout[index];
    return { ...base, digest, headline: `Segment ${position} pays ${fmtX(cents)}`,
      rows: [
        { label: "u (first 8 hex ÷ 2^32)", value: String(u) },
        { label: "Position (1-indexed)", value: String(position) },
        { label: "Segment index (0-based)", value: String(index) },
        { label: "Payout on that segment", value: fmtX(cents) },
        { label: "Full layout (cents, in wheel order)", value: layout.join(", ") },
      ] };
  }

  if (game === "plinko") {
    const rows = Math.min(16, Math.max(8, Math.floor(inp.plinkoRows) || 12));
    const digest = await hmac512(serverSeed, clientSeed, inp.nonce);
    const path: ("L" | "R")[] = [];
    for (let i = 0; i < rows; i++) {
      const u = parseInt(digest.slice(i * 8, i * 8 + 8), 16) / TWO_32;
      path.push(u < 0.5 ? "L" : "R");
    }
    const slot = path.filter((s) => s === "R").length;
    const cents = PLINKO_TABLES_CENTS[inp.plinkoMode][rows][slot];
    return { ...base, digest, headline: `Slot ${slot} pays ${fmtX(cents)}`,
      rows: [
        { label: "Path", value: path.join("") },
        { label: "Slot (number of R bounces)", value: String(slot) },
        { label: `Payout (${inp.plinkoMode}, ${rows} rows)`, value: fmtX(cents) },
      ],
      sequence: path.map((s, i) => ({ label: `Row ${i + 1}`, value: s === "L" ? "← Left" : "Right →" })) };
  }

  if (game === "mines") {
    const mines = Math.min(24, Math.max(1, Math.floor(inp.mines) || 4));
    const us = await uniforms(serverSeed, clientSeed, inp.nonce, 24);
    const a = Array.from({ length: 25 }, (_, i) => i);
    let k = 0;
    for (let i = 24; i >= 1; i--) { const j = Math.floor(us[k++] * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    const positions = a.slice(0, mines);
    return { ...base, digest: null, headline: `Mines at tiles ${[...positions].sort((x, y) => x - y).join(", ")}`,
      rows: [
        { label: "Shuffled board", value: a.join(", ") },
        { label: `Mine positions (${mines} mines, sorted)`, value: [...positions].sort((x, y) => x - y).join(", ") },
      ],
      minePositions: positions };
  }

  if (game === "keno") {
    const us = await uniforms(serverSeed, clientSeed, inp.nonce, 39);
    const a = Array.from({ length: 40 }, (_, i) => i + 1);
    let k = 0;
    for (let i = 39; i >= 1; i--) { const j = Math.floor(us[k++] * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    const draw = a.slice(0, 10);
    return { ...base, digest: null, headline: `Draw: ${draw.join(", ")}`,
      rows: [{ label: "Drawn numbers (in draw order)", value: draw.join(", ") }],
      kenoDraw: draw };
  }

  // tower
  const spec = TOWER_DIFFICULTIES[inp.towerDifficulty];
  const board: number[][] = [];
  for (let f = 0; f < 9; f++) {
    const baseMsg = `${clientSeed}:${inp.nonce}:${f}`;
    let digest = await hmac256ForMessage(serverSeed, baseMsg);
    const traps: number[] = [];
    let round = 0;
    for (let i = 0; traps.length < spec.traps; i++) {
      if (i * 8 + 8 > digest.length) {
        round += 1;
        digest = await hmac256ForMessage(serverSeed, `${baseMsg}:${round}`);
        i = -1;
        continue;
      }
      const tile = Math.floor((parseInt(digest.slice(i * 8, i * 8 + 8), 16) / TWO_32) * spec.tiles);
      if (!traps.includes(tile)) traps.push(tile);
    }
    board.push(traps);
  }
  return { ...base, digest: null, headline: `Floor 1 traps: tile ${board[0].join(", ")} (${spec.label})`,
    rows: board.map((traps, f) => ({ label: `Floor ${f + 1} (floor ${f})`, value: `trap tile${traps.length > 1 ? "s" : ""} ${traps.join(", ")} of 0–${spec.tiles - 1}` })),
    towerBoard: board };
}

// ---------- Crash seed hash chain (Part 15 engine, Part 34 verify) ----------
//
// Chained Crash series commit every round before the series starts:
// seed_{p+1} hashes to seed_p (sha256(seed_{p+1}) = seed_p), the
// terminus T = sha256(seed_0) and domain-separated checkpoints
// checkpoint_j = sha256("blaze-crash-checkpoint:" + seed_{100j}) are
// published up front via GET /api/wager/crash-series. A revealed seed
// at position p is verified by hashing it (p mod 100) times down to
// the checkpoint seed and checking the domain-separated hash — never
// more than 99 hashes. Legacy rounds (no series covering them) verify
// exactly as before: per-round hash commitment only.

export type CrashSeriesCommitment = {
  seriesIndex: number;
  startRound: number;
  length: number;
  terminusHash: string;
  checkpoints: unknown;
  status?: string;
  publishedAt?: string;
};

export type CrashChainCheck = {
  chained: boolean;
  seriesIndex: number | null;
  position: number | null;
  checkpointIndex: number | null;
  hashesWalked: number | null;
  checkpointMatch: boolean | null;
  terminusMatch: boolean | null;
  linkMatch: boolean | null;
  rows: { label: string; value: string }[];
};

function checkpointHashAt(checkpoints: unknown, j: number): string | null {
  if (!Array.isArray(checkpoints)) return null;
  const entry = checkpoints[j] as unknown;
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    const o = entry as Record<string, unknown>;
    for (const k of ["hash", "checkpointHash", "value"]) {
      if (typeof o[k] === "string") return o[k] as string;
    }
  }
  return null;
}

export async function verifyCrashChain(
  serverSeed: string,
  roundNumber: number,
  seriesList: CrashSeriesCommitment[],
  previousSeed?: string | null,
): Promise<CrashChainCheck> {
  const seed = serverSeed.trim();
  const series = seriesList.find(
    (s) => Number.isInteger(s.startRound) && Number.isInteger(s.length)
      && roundNumber >= s.startRound && roundNumber < s.startRound + s.length,
  );
  if (!series) {
    return {
      chained: false, seriesIndex: null, position: null, checkpointIndex: null,
      hashesWalked: null, checkpointMatch: null, terminusMatch: null, linkMatch: null,
      rows: [{ label: "Seed chain", value: "Legacy round — verified by its per-round hash commitment (no chain series covers this round)" }],
    };
  }
  const position = roundNumber - series.startRound;
  const checkpointIndex = Math.floor(position / 100);
  const hashesWalked = position % 100;
  let walked = seed;
  for (let i = 0; i < hashesWalked; i++) walked = await sha256Hex(walked);
  const publishedCheckpoint = checkpointHashAt(series.checkpoints, checkpointIndex);
  const checkpointMatch = publishedCheckpoint === null
    ? null
    : (await sha256Hex(`blaze-crash-checkpoint:${walked}`)) === publishedCheckpoint.toLowerCase();
  // The walk reaches seed_0 only inside the first checkpoint block;
  // there the terminus can be checked directly too.
  const terminusMatch = checkpointIndex === 0
    ? (await sha256Hex(walked)) === series.terminusHash.toLowerCase()
    : null;
  // Previous-seed link: sha256(seed_p) must equal the previous round's
  // revealed seed, where that round is chained (position > 0) and revealed.
  const linkMatch = position > 0 && previousSeed
    ? (await sha256Hex(seed)) === previousSeed.trim()
    : null;
  const yn = (b: boolean | null) => (b === null ? "not checked" : b ? "✓ match" : "✗ MISMATCH");
  return {
    chained: true, seriesIndex: series.seriesIndex, position, checkpointIndex,
    hashesWalked, checkpointMatch, terminusMatch, linkMatch,
    rows: [
      { label: "Seed chain", value: `Series ${series.seriesIndex}, position ${position} (round ${roundNumber})` },
      { label: "Checkpoint walk", value: `${hashesWalked} hash${hashesWalked === 1 ? "" : "es"} to checkpoint ${checkpointIndex} seed, domain-separated hash ${yn(checkpointMatch)}` },
      { label: "Terminus", value: checkpointIndex === 0 ? yn(terminusMatch) : "covered by checkpoint commitment" },
      { label: "Previous-seed link", value: position === 0 ? "first chained round — no previous chained seed" : yn(linkMatch) },
    ],
  };
}
