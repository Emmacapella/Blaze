import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Build marker: 2026-11-25 unify — touching this shared module forces every
// API route chunk to recompile against the current environment, ending the
// mixed-build state where different routes read different databases.
// Env vars (set in Vercel, never in code):
//  NEXT_PUBLIC_SUPABASE_URL              — Supabase Project URL
//  NEXT_PUBLIC_SUPABASE_ANON_KEY         — anon key (or publishable key)
//  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY  — publishable key (newer name, fallback)
//  SUPABASE_SERVICE_ROLE_KEY             — service role secret (server only)

export function supabaseConfig() {
  // Runtime var FIRST: NEXT_PUBLIC_* values are inlined at build time and a
  // stale build chunk can keep serving an old project's URL long after the
  // Vercel setting changed (the 25 Nov 2026 split-brain). NEXT_SUPABASE_URL
  // is read live at runtime, so every route always reaches the same project.
  const url =
    process.env.NEXT_SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    "";
  const publicKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  return {
    url,
    publicKey,
    serviceKey,
    hasUrl: url.length > 0,
    hasPublicKey: publicKey.length > 0,
    hasServiceKey: serviceKey.length > 0,
  };
}

// CRITICAL (25 Nov 2026 split-brain root cause): Next.js caches fetch()
// responses in its Data Cache, which persists ACROSS deployments. PostgREST
// reads made through supabase-js are GET fetches — once cached, a route kept
// serving a frozen snapshot of the database (old conversion rate, zero
// tokens) no matter what changed in Supabase. Every Supabase client below
// therefore fetches with cache: "no-store" so reads are always live.
const noStoreFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, cache: "no-store" });

/** Browser/anon client — safe to expose, protected by Row Level Security. */
export function createBrowserSupabase(): SupabaseClient | null {
  const { url, publicKey, hasUrl, hasPublicKey } = supabaseConfig();
  if (!hasUrl || !hasPublicKey) return null;
  return createClient(url, publicKey, { global: { fetch: noStoreFetch } });
}

/** Server-only client — bypasses RLS. Never import from client components. */
export function createServiceSupabase(): SupabaseClient | null {
  const { url, serviceKey, hasUrl, hasServiceKey } = supabaseConfig();
  if (!hasUrl || !hasServiceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: noStoreFetch },
  });
}

/** Server-side anon client for Auth OTP calls (no session persistence). */
export function createAnonSupabase(): SupabaseClient | null {
  const { url, publicKey, hasUrl, hasPublicKey } = supabaseConfig();
  if (!hasUrl || !hasPublicKey) return null;
  return createClient(url, publicKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: noStoreFetch },
  });
}
