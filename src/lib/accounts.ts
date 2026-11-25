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
 * How many tokens a user's settled ad revenue can still approve.
 * Emmanuel's model: the user is credited 45% of the ad revenue they
 * generated. A token's face value is one point (conversion anchor:
 * usdt per point from admin_settings). So:
 *   capacityTokens = floor(settledUsd * 0.45 / usdtPerPoint)
 *   remaining      = capacityTokens - tokens already converted
 * Example: $0.05 settled revenue, anchor 0.0005 USDT/pt ->
 * capacity 45 tokens -> 45 points credited.
 */
export async function approvalCapacity(svc: SupabaseClient, userId: string) {
  const { data: rev } = await svc.from("revenue_records").select("settled_usd").eq("user_id", userId);
  const settledUsd = (rev ?? []).reduce((sum, r) => sum + Number(r.settled_usd || 0), 0);
  const { data: conv } = await svc.from("admin_settings").select("value").eq("key", "conversion").maybeSingle();
  const usdt = typeof conv?.value?.usdt === "number" ? conv.value.usdt : 0.5;
  const pts = typeof conv?.value?.points === "number" ? conv.value.points : 1000;
  const usdtPerPoint = usdt / pts;
  const capacityTokens = usdtPerPoint > 0 ? Math.floor((settledUsd * 0.45) / usdtPerPoint) : 0;
  const { converted } = await tokensSummary(svc, userId);
  return {
    settledUsd,
    capacityTokens,
    convertedTokens: converted,
    remainingTokens: Math.max(0, capacityTokens - converted),
  };
}

/**
 * Convert a user's due tokens into points, 1 token = 1 point — but ONLY
 * as many as their settled ad revenue approves (see approvalCapacity).
 * A token is due when its hold (available_at) has passed. Whole token
 * rows convert oldest-first; a row larger than the remaining capacity
 * waits. Token rows keep their gross amounts, so per-user tracking shows
 * tokens earned -> tokens approved/converted -> points credited, and the
 * points credited always equal 45% of the revenue that backed them.
 * Idempotent via the unique points source_ref "token:<id>".
 */
export type TokenSettlement = {
  mode: "timed_auto" | "revenue";
  autoAfterHours: number;
  creditPercent: number;
};

/**
 * Token settlement config (admin_settings key "token_settlement").
 * TEMPORARY DEFAULT (Emmanuel, 25 Nov 2026, "just for now"): while no real
 * ad revenue flows yet, tokens settle automatically 3 hours after they are
 * earned, crediting 45% of the token amount as points. When Part 8 revenue
 * lands, set the setting to {"mode": "revenue"} and approval becomes fully
 * revenue-gated (approvalCapacity) with 1 token = 1 point.
 */
export async function getTokenSettlement(svc: SupabaseClient): Promise<TokenSettlement> {
  const { data } = await svc.from("admin_settings").select("value").eq("key", "token_settlement").maybeSingle();
  const v = (data?.value ?? {}) as { mode?: string; auto_after_hours?: number; credit_percent?: number };
  return {
    mode: v.mode === "revenue" ? "revenue" : "timed_auto",
    autoAfterHours: typeof v.auto_after_hours === "number" ? v.auto_after_hours : 3,
    creditPercent: typeof v.credit_percent === "number" ? v.credit_percent : 45,
  };
}

export async function settleTokens(svc: SupabaseClient, userId: string) {
  const cfg = await getTokenSettlement(svc);
  if (cfg.mode === "timed_auto") {
    const cutoff = new Date(Date.now() - cfg.autoAfterHours * 3600_000).toISOString();
    const { data: due } = await svc
      .from("tokens_ledger")
      .select("id, kind, amount")
      .eq("user_id", userId)
      .eq("status", "pending")
      .lte("created_at", cutoff)
      .order("created_at", { ascending: true });
    for (const row of due ?? []) {
      const credited = Math.floor((row.amount * cfg.creditPercent) / 100);
      if (credited > 0) {
        const { error: insErr } = await svc.from("points_ledger").insert({
          user_id: userId, kind: row.kind, amount: credited,
          status: "available", available_at: new Date().toISOString(),
          source_ref: `token:${row.id}`,
        });
        if (insErr && !String(insErr.message).includes("duplicate")) continue;
      }
      await svc.from("tokens_ledger").update({ status: "converted" }).eq("id", row.id).eq("status", "pending");
    }
    return;
  }
  const { remainingTokens } = await approvalCapacity(svc, userId);
  if (remainingTokens <= 0) return;
  const { data: due } = await svc
    .from("tokens_ledger")
    .select("id, kind, amount")
    .eq("user_id", userId)
    .eq("status", "pending")
    .lte("available_at", new Date().toISOString())
    .order("created_at", { ascending: true });
  let remaining = remainingTokens;
  for (const row of due ?? []) {
    if (row.amount > remaining) continue;
    const { error: insErr } = await svc.from("points_ledger").insert({
      user_id: userId, kind: row.kind, amount: row.amount,
      status: "available", available_at: new Date().toISOString(),
      source_ref: `token:${row.id}`,
    });
    if (insErr && !String(insErr.message).includes("duplicate")) continue;
    const { error: updErr } = await svc.from("tokens_ledger").update({ status: "converted" }).eq("id", row.id).eq("status", "pending");
    if (!updErr) remaining -= row.amount;
  }
}
