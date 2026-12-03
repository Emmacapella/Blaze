import type { SupabaseClient } from "@supabase/supabase-js";

// Shared read-time exclusion for internal/test accounts (migration-020:
// profiles.is_test). Public surfaces — the payouts wall, leaderboards and
// the public bet feeds — call this and drop test accounts from what they
// RETURN. Nothing is deleted and no write path changes; the flag is set
// server-side only (admin toggle / SQL), never by the client.
//
// Rollout safety: if the is_test column does not exist yet (migration-020
// not run), the query errors and this returns an empty set — public
// surfaces behave exactly as before until the migration lands, then the
// exclusion switches on with no further deploy.
export async function testUserIds(svc: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await svc
    .from("profiles")
    .select("id")
    .eq("is_test", true)
    .limit(1000);
  if (error) return new Set<string>();
  return new Set((data ?? []).map((r) => r.id as string));
}
