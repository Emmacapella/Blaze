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
// FALLBACK: if the Postgres path is unavailable (migration-023 not run
// yet, or Supabase unconfigured), the limiter degrades to the original
// in-memory buckets for that call — a brake that exists beats a route
// that errors, and the degradation is temporary by construction.
import { createServiceSupabase } from "@/lib/supabase";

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
 * resets. Postgres-backed (migration-023); in-memory fallback.
 */
export async function rateLimit(key: string, limit: number, windowMs: number): Promise<{ ok: boolean; retryAfterSec: number }> {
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
  } catch { /* fall through to the in-memory brake */ }
  return memoryRateLimit(key, limit, windowMs);
}
