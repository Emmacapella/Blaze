import type { SupabaseClient } from "@supabase/supabase-js";

export async function pointsSummary(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from("points_ledger").select("amount, status, available_at").eq("user_id", userId);
  const now = Date.now();
  let pending = 0, available = 0;
  for (const row of data ?? []) {
    // Effective balance: a pending row whose hold has passed counts as
    // Available (date-aware, read-only — the stored status is not flipped).
    const due = row.status === "available" ||
      (row.status === "pending" && row.available_at && new Date(row.available_at).getTime() <= now);
    if (due) available += row.amount;
    else if (row.status === "pending") pending += row.amount;
  }
  return { pending, available };
}

/** Returns the other user's id if this device already belongs to someone else. */
export async function deviceConflict(svc: SupabaseClient, fingerprint: string, userId: string) {
  if (!fingerprint) return null;
  const { data } = await svc.from("devices").select("user_id").eq("fingerprint_hash", fingerprint).maybeSingle();
  return data && data.user_id !== userId ? data.user_id : null;
}

export async function recordDevice(svc: SupabaseClient, userId: string, fingerprint: string, userAgent: string) {
  if (!fingerprint) return;
  await svc.from("devices").upsert(
    { user_id: userId, fingerprint_hash: fingerprint, user_agent: userAgent.slice(0, 300), last_seen_at: new Date().toISOString() },
    { onConflict: "fingerprint_hash" },
  );
}

/** Resolve the user from a Supabase access token — the ONLY trusted identity source. */
export async function userFromToken(svc: SupabaseClient, token: string) {
  if (!token) return null;
  const { data, error } = await svc.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}
