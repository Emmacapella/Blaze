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

/** HMAC_SHA512 variant for Hash Dice (BC.Game's published method for that
 *  game: server seed as key, "clientSeed:nonce" as message). Added beside
 *  the SHA-256 core WITHOUT changing any existing game's derivation. */
export function hmacSha512Digest(serverSeed: string, clientSeed: string, nonce: number): string {
  return createHmac("sha512", serverSeed).update(`${clientSeed}:${nonce}`, "utf8").digest("hex");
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

/** Plinko path from an HMAC-SHA512 digest (BC.Game's published Plinko
 *  method): the digest splits into 16 groups of 8 hex chars; group i is a
 *  uniform in [0, 1) — below 0.5 the ball falls LEFT at row i, otherwise
 *  RIGHT. Only the first `rows` groups are used (rows <= 16 always). */
export function plinkoPathFromDigest(digest: string, rows: number): ("L" | "R")[] {
  const path: ("L" | "R")[] = [];
  for (let i = 0; i < rows; i++) {
    const u = parseInt(digest.slice(i * 8, i * 8 + 8), 16) / TWO_32;
    path.push(u < 0.5 ? "L" : "R");
  }
  return path;
}

/** The full Plinko path for a bet: HMAC_SHA512(serverSeed, clientSeed:nonce)
 *  via hmacSha512Digest above, then plinkoPathFromDigest. The slot the ball
 *  lands in is the number of "R" steps. Pinned by scripts/wager/test-plinko.ts
 *  (worked example in that file). */
export function plinkoPath(serverSeed: string, clientSeed: string, nonce: number, rows: number): ("L" | "R")[] {
  return plinkoPathFromDigest(hmacSha512Digest(serverSeed, clientSeed, nonce), rows);
}
