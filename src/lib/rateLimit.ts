// Tiny in-memory fixed-window rate limiter for API routes.
//
// HONEST LIMITS: on Vercel each serverless instance has its own memory, so
// this is a best-effort brake (it stops a single script hammering one
// instance and makes casual abuse expensive), not a hard global limit. For a
// hard limit across instances, back this same interface with Upstash Redis
// or a Supabase table — callers won't need to change.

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

/**
 * Count one hit for `key`. Returns ok=false once more than `limit` hits land
 * inside `windowMs`, plus how many seconds until the window resets.
 */
export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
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
