import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256Hex } from "./fair";

// Seed hash chain for shared rounds (Emmanuel's ruling, 10 Dec 2026 —
// Crash first, Double second; the seed-pair games do not need it).
//
// WHY: per-round seeds are generated and committed in the same instant,
// so the operator is only ever committed one round at a time. A chain
// commits thousands of rounds before the first bet: the terminus and
// checkpoint hashes are published before the series starts, and every
// reveal can be checked against them.
//
// CHAIN MATHS (derivation of crash points is UNCHANGED — HMAC-SHA256
// (seed, "crash:" + roundNumber), 52-bit r, integer cents):
//   A series is `length` seeds consumed oldest-first (position 0 first).
//   sha256(seed_{p+1}) = seed_p, so each reveal hash-links to the
//   previous round's seed. The root (32 random bytes) is the LAST seed.
//   Terminus T = sha256(seed_0). Checkpoints every `checkpointEvery`
//   rounds: checkpoint_j = sha256("blaze-crash-checkpoint:" + seed_{100j})
//   — domain-separated hashes, never raw chain values (publishing a raw
//   value would leak that round's seed in advance). Verifying a reveal
//   at position p hashes it (p mod 100) times to the checkpoint seed,
//   then one domain hash: never more than ~100 hashes. A revealed seed
//   hashes toward the terminus (the past), never toward future seeds.
//
// STORAGE (migration-030): crash_seed_series holds the published
// commitments; crash_seed_chain holds the not-yet-consumed seeds
// (service-role only, RLS deny-all — same trust model as today's seeds
// in crash_rounds). Series creation is one atomic RPC
// (create_crash_series) so racing generators can never interleave two
// chains: one lands, the other is told it already exists.
//
// ACTIVATION is deliberate: admin_settings 'crash_seed_chain'
// {enabled: true}. Default OFF, and every path here degrades to the
// legacy per-round behaviour when the flag is off or migration-030 has
// not run yet — the code deploys before the migration.

export const CHAIN_CONFIG = {
  /** Rounds per series. */
  length: 10000,
  /** Checkpoint spacing within a series. */
  checkpointEvery: 100,
  /** Generate the next series when fewer than this many positions remain. */
  rolloverThreshold: 1000,
  /** Legacy rounds between activation and the first chained round. */
  activationBuffer: 5,
};

export type SeedSeries = {
  id: string;
  game: string;
  series_index: number;
  start_round: number;
  length: number;
  terminus_hash: string;
  checkpoints: string[];
  status: string;
  published_at: string;
};

export function checkpointHash(seed: string): string {
  return sha256Hex(`blaze-crash-checkpoint:${seed}`);
}

/** Build a fresh chain: seeds[0] is consumed first, seeds[length-1] is the random root. */
export function buildSeedChain(length: number = CHAIN_CONFIG.length): {
  seeds: string[];
  terminusHash: string;
  checkpoints: string[];
} {
  const seeds = new Array<string>(length);
  seeds[length - 1] = randomBytes(32).toString("hex");
  for (let p = length - 2; p >= 0; p--) seeds[p] = sha256Hex(seeds[p + 1]);
  const checkpoints: string[] = [];
  for (let j = 0; j * CHAIN_CONFIG.checkpointEvery < length; j++) {
    checkpoints.push(checkpointHash(seeds[j * CHAIN_CONFIG.checkpointEvery]));
  }
  return { seeds, terminusHash: sha256Hex(seeds[0]), checkpoints };
}

/**
 * Verify a revealed seed belongs to the chain at `position`, using the
 * published checkpoints (≤ checkpointEvery hashes). Part 34's /verify
 * uses this; it is pure so it can run anywhere.
 */
export function verifyChainReveal(seed: string, position: number, checkpoints: string[]): boolean {
  const every = CHAIN_CONFIG.checkpointEvery;
  if (!Number.isInteger(position) || position < 0) return false;
  const j = Math.floor(position / every);
  if (j >= checkpoints.length) return false;
  let h = seed;
  for (let i = 0; i < position - j * every; i++) h = sha256Hex(h);
  return checkpointHash(h) === checkpoints[j];
}

/** Verify a revealed seed against the series terminus (hashes position+1 times). */
export function verifyTerminus(seed: string, position: number, terminusHash: string): boolean {
  if (!Number.isInteger(position) || position < 0) return false;
  let h = seed;
  for (let i = 0; i <= position; i++) h = sha256Hex(h);
  return h === terminusHash;
}

// ---------- DB-facing helpers (all degrade safely pre-migration) ----------

/** The activation flag. Missing row / any error = OFF (today's behaviour). */
export async function readChainFlag(svc: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await svc.from("admin_settings").select("value")
      .eq("key", "crash_seed_chain").maybeSingle();
    if (error) return false;
    const v = (data?.value ?? {}) as Record<string, unknown>;
    return v.enabled === true;
  } catch {
    return false;
  }
}

/**
 * All series for a game, oldest first. Returns null when the table does
 * not exist yet (migration-030 not run) or on any error — callers treat
 * null as "chain unavailable, use legacy behaviour".
 */
export async function loadSeries(svc: SupabaseClient, game: string): Promise<SeedSeries[] | null> {
  try {
    const { data, error } = await svc.from("crash_seed_series").select("*")
      .eq("game", game).order("series_index", { ascending: true });
    if (error) return null;
    return (data ?? []) as SeedSeries[];
  } catch {
    return null;
  }
}

export type GenerateResult = "created" | "existed" | "error";

/**
 * Generate a series and insert it atomically via the create_crash_series
 * RPC. "existed" means a racing generator won — its chain is the chain;
 * ours is discarded whole, so seeds can never interleave.
 */
export async function generateSeries(
  svc: SupabaseClient, game: string, seriesIndex: number, startRound: number,
): Promise<GenerateResult> {
  try {
    const { seeds, terminusHash, checkpoints } = buildSeedChain();
    const { data, error } = await svc.rpc("create_crash_series", {
      p_game: game,
      p_series_index: seriesIndex,
      p_start_round: startRound,
      p_length: seeds.length,
      p_terminus_hash: terminusHash,
      p_checkpoints: checkpoints,
      p_seeds: seeds,
    });
    if (error) return "error";
    return data === true ? "created" : "existed";
  } catch {
    return "error";
  }
}

export type ChainSeed = { seed: string; seriesId: string; position: number };

/**
 * Chain seeds for a round-number range, keyed by round number. Returns
 * null on error (table missing etc.) — callers must then stop creating
 * rounds rather than fall back to ad-hoc seeds inside a series range.
 */
export async function fetchChainSeeds(
  svc: SupabaseClient, game: string, fromRound: number, toRound: number,
): Promise<Map<number, ChainSeed> | null> {
  try {
    const { data, error } = await svc.from("crash_seed_chain")
      .select("round_number, seed, series_id, position")
      .eq("game", game).gte("round_number", fromRound).lte("round_number", toRound);
    if (error) return null;
    const map = new Map<number, ChainSeed>();
    for (const r of (data ?? []) as Array<{ round_number: number; seed: string; series_id: string; position: number }>) {
      map.set(r.round_number, { seed: r.seed, seriesId: r.series_id, position: r.position });
    }
    return map;
  } catch {
    return null;
  }
}

/** Public commitments for /verify (Part 34). Empty list pre-migration. */
export async function listSeriesCommitments(svc: SupabaseClient, game: string) {
  const series = await loadSeries(svc, game);
  if (!series) return [];
  return series.map((s) => ({
    seriesIndex: s.series_index,
    startRound: s.start_round,
    length: s.length,
    terminusHash: s.terminus_hash,
    checkpoints: s.checkpoints,
    status: s.status,
    publishedAt: s.published_at,
  }));
}
