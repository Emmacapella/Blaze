// Fixed-window rate limiter for API routes, backed by Postgres
// (Security Review M3): counters live in rate_limit_counters and the
// increment-and-check is ONE atomic statement inside rate_limit_hit
// (migration-023), so limits hold across serverless instances — the
// old per-instance in-memory buckets let a script multiply its
// allowance by the instance count.
//
// The exported interface is unchanged (clientIp + rateLimit(key,
// limit, windowMs)); rateLimit is now async and callers await it. One
// semantic shift: windows are aligned to the clock (bucket =
// floor(now / window)) instead of starting at the first hit.
//
// FALLBACK POLICY (Security Review recheck N2): if the Postgres path
// is unavailable (RPC error, Supabase unconfigured), what happens is
// the CALLER's choice, passed as { failClosed: true }:
//   - Sensitive routes (login, register, session start, payout
//     request) fail CLOSED: the hit is denied. A database hiccup must
//     not silently lift the brake exactly when it is needed.
//   - Low-risk routes keep the original in-memory degradation — a
//     brake that exists beats a route that errors. Call sites that
//     pass nothing get this default; the choice is deliberate per
//     route, never accidental.
import { createServiceSupabase } from "@/lib/supabase";

/** Retry hint (seconds) returned when a fail-closed limiter denies a
 *  hit because the Postgres path is unavailable. */
const FAIL_CLOSED_RETRY_SEC = 60;

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
const MAX_KEYS = 5000; // memory guard

/** Best-effort client IP. Vercel sets x-forwarded-for; first entry is the client. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

function memoryRateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (buckets.size > MAX_KEYS) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    if (buckets.size > MAX_KEYS) buckets.clear();
  }
  const cur = buckets.get(key);
  if (!cur || cur.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  cur.count += 1;
  if (cur.count > limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfterSec: 0 };
}

/**
 * Count one hit for `key`. Returns ok=false once more than `limit` hits
 * land inside the window, plus how many seconds until the window
 * resets. Postgres-backed (migration-023). Pass { failClosed: true }
 * on routes where the limiter is the primary brake (auth, sessions,
 * payouts): if the Postgres path errors, the hit is DENIED instead of
 * degrading to per-instance memory (recheck N2).
 */
export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  opts?: { failClosed?: boolean },
): Promise<{ ok: boolean; retryAfterSec: number }> {
  try {
    const svc = createServiceSupabase();
    if (svc) {
      const { data, error } = await svc.rpc("rate_limit_hit", {
        p_key: key,
        p_limit: limit,
        p_window_seconds: Math.max(1, Math.round(windowMs / 1000)),
      });
      const row = Array.isArray(data) ? data[0] : data;
      if (!error && row && typeof row.allowed === "boolean") {
        return { ok: row.allowed, retryAfterSec: Number(row.retry_after_seconds || 0) };
      }
    }
  } catch { /* handled by the fallback policy below */ }
  if (opts?.failClosed) return { ok: false, retryAfterSec: FAIL_CLOSED_RETRY_SEC };
  return memoryRateLimit(key, limit, windowMs);
}
