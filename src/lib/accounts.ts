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

/** Token balances: raw earnings not yet converted into points. */
export async function tokensSummary(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from("tokens_ledger").select("amount, status").eq("user_id", userId);
  let pending = 0, converted = 0;
  for (const row of data ?? []) {
    if (row.status === "pending") pending += row.amount;
    if (row.status === "converted") converted += row.amount;
  }
  return { pending, converted };
}

/**
 * Convert a user's due tokens into points (Emmanuel's model, Option A as
 * amended): a token is due when its hold (available_at) has passed; on
 * conversion the user is credited 45% of the token amount as points
 * (floor), and Blaze retains the rest. The token row keeps the gross
 * amount, so per-user tracking shows tokens earned -> tokens converted ->
 * points credited.
 * Idempotent: the points row carries source_ref "token:<id>" protected by a
 * unique index, and the token row is flipped to 'converted'.
 */
export async function settleTokens(svc: SupabaseClient, userId: string) {
  const { data: due } = await svc
    .from("tokens_ledger")
    .select("id, kind, amount")
    .eq("user_id", userId)
    .eq("status", "pending")
    .lte("available_at", new Date().toISOString());
  for (const row of due ?? []) {
    const credited = Math.floor(row.amount * 0.45);
    if (credited <= 0) {
      await svc.from("tokens_ledger").update({ status: "converted" }).eq("id", row.id).eq("status", "pending");
      continue;
    }
    const { error: insErr } = await svc.from("points_ledger").insert({
      user_id: userId, kind: row.kind, amount: credited,
      status: "available", available_at: new Date().toISOString(),
      source_ref: `token:${row.id}`,
    });
    if (insErr && !String(insErr.message).includes("duplicate")) continue;
    await svc.from("tokens_ledger").update({ status: "converted" }).eq("id", row.id).eq("status", "pending");
  }
}
