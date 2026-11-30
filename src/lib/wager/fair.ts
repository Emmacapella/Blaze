import { createHash, createHmac, randomBytes } from "node:crypto";

// Provably fair core (BC.Game / Stake style). SERVER ONLY — never import
// this from a client component (it would expose nothing secret, but outcome
// derivation must only ever run on the server).
//
// PROTOCOL
//   digest = HMAC_SHA256(key = server_seed, message = client_seed + ":" + nonce)
//   r      = parseInt(digest[0..13), 16) / 2^52           -> r in [0, 1)
//
// EXTRA ENTROPY (games that need more than one uniform: Plinko, Hi-Lo, ...)
// uniformStream() yields, in this exact order:
//   1. r                      — first 13 hex chars of digest(round 0) / 2^52
//   2. u1..u6                 — hex chars [13,21) [21,29) [29,37) [37,45)
//                               [45,53) [53,61) of digest(round 0),
//                               each as parseInt(8 hex, 16) / 2^32
//   3. if more are needed, round k >= 1 uses
//        digest_k = HMAC_SHA256(server_seed, client_seed + ":" + nonce + ":" + k)
//      and yields hex chars [0,8) [8,16) ... [56,64) as parseInt(8 hex)/2^32
//      (8 uniforms per round), then continues with round k+1.
//
// WORKED EXAMPLE (reproduce with any HMAC tool)
//   server_seed = "blaze-doc-example-server-seed"
//   client_seed = "blaze-doc-example-client"
//   nonce       = 7
//   message     = "blaze-doc-example-client:7"
//   digest      = 27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b
//   first 13 hex = "27946ad25c5e6" -> r = 0.15460841785204016
//   Crash point = max(1.00, floor(0.97 / (1 - r) * 100) / 100) = 1.14x
//   sha256(server_seed) = d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5
//   (also reproduced with Python hmac; pinned by scripts/wager/test.ts)
//
// VERIFYING A HISTORICAL BET
//   After the player rotates, the old server seed is revealed. Anyone can then
//   (1) check sha256(revealed_seed) == the server_seed_hash shown at bet time,
//   (2) recompute HMAC(revealed_seed, client_seed + ":" + nonce) and
//   (3) re-derive the outcome with the game formula. All three must match.

export const TWO_52 = 2 ** 52;
export const TWO_32 = 2 ** 32;

export function newServerSeed(): string {
  return randomBytes(32).toString("hex");
}

export function newDefaultClientSeed(): string {
  return randomBytes(8).toString("hex");
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hmacDigest(serverSeed: string, clientSeed: string, nonce: number, round = 0): string {
  const message = round === 0 ? `${clientSeed}:${nonce}` : `${clientSeed}:${nonce}:${round}`;
  return createHmac("sha256", serverSeed).update(message, "utf8").digest("hex");
}

/** First uniform r in [0, 1) from a digest (13 hex chars = 52 bits). */
export function rFromDigest(digest: string): number {
  return parseInt(digest.slice(0, 13), 16) / TWO_52;
}

/** HMAC_SHA256(serverSeed, message) for callers that build their own message
 *  (shared Crash rounds use the message "crash:" + round_number). */
export function hmacDigestForMessage(serverSeed: string, message: string): string {
  return createHmac("sha256", serverSeed).update(message, "utf8").digest("hex");
}

/** The single uniform for a free-form message. */
export function rForMessage(serverSeed: string, message: string): number {
  return rFromDigest(hmacDigestForMessage(serverSeed, message));
}

/** The single uniform most games need. */
export function rFor(serverSeed: string, clientSeed: string, nonce: number): number {
  return rFromDigest(hmacDigest(serverSeed, clientSeed, nonce));
}

/** HMAC_SHA512(serverSeed, clientSeed + ":" + nonce) as hex (128 chars) —
 *  Plinko's published fairness method (BC.Game). */
export function hmac512Digest(serverSeed: string, clientSeed: string, nonce: number): string {
  return createHmac("sha512", serverSeed).update(`${clientSeed}:${nonce}`, "utf8").digest("hex");
}

/**
 * Plinko path from the SHA512 digest: split into 16 groups of 8 hex chars;
 * group i is a uniform in [0, 1) (parseInt(group, 16) / 2^32); below 0.5 the
 * ball falls LEFT at row i, otherwise RIGHT. Only the first `rows` groups
 * are used (rows <= 16). The slot is the number of RIGHTs.
 *
 * WORKED EXAMPLE (reproduce with any HMAC tool; pinned in
 * scripts/wager/test-plinko.ts and recomputed independently with Python):
 *   server_seed = "blaze-plinko-example-server-seed"
 *   client_seed = "blaze-plinko-example-client", nonce = 1
 *   sha256(server_seed) = b945c4a2b8331b30044740c66f9f04f05aa1fc05ae098b121db3df106e04b72d
 *   digest = 4eb88b3f4820ecd23f2ee5e8552ac947a77afa6c3fdcaccd91db3b06329e30f3
 *            64f342805760311f56230d58388e6ce3e7337b85abfb39dc85fbc3de3917351f
 *   groups 1..12 -> L L L L R L R L L L L L  (slot 2 of 12 rows)
 *   High 12-row table, slot 2 = 6.67x -> a 100-pt stake pays 667 pts.
 */
export function plinkoPathFromDigest(digest: string, rows: number): ("L" | "R")[] {
  const path: ("L" | "R")[] = [];
  for (let i = 0; i < rows; i++) {
    const u = parseInt(digest.slice(i * 8, i * 8 + 8), 16) / TWO_32;
    path.push(u < 0.5 ? "L" : "R");
  }
  return path;
}

export function plinkoPath(serverSeed: string, clientSeed: string, nonce: number, rows: number): ("L" | "R")[] {
  return plinkoPathFromDigest(hmac512Digest(serverSeed, clientSeed, nonce), rows);
}

/** Ordered uniform stream — see the consumption order in the header. */
export function* uniformStream(serverSeed: string, clientSeed: string, nonce: number): Generator<number, never, void> {
  const d0 = hmacDigest(serverSeed, clientSeed, nonce, 0);
  yield rFromDigest(d0);
  for (let i = 13; i + 8 <= 61; i += 8) yield parseInt(d0.slice(i, i + 8), 16) / TWO_32;
  for (let round = 1; ; round++) {
    const d = hmacDigest(serverSeed, clientSeed, nonce, round);
    for (let i = 0; i + 8 <= 64; i += 8) yield parseInt(d.slice(i, i + 8), 16) / TWO_32;
  }
}
