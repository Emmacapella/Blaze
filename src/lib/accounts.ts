import type { SupabaseClient } from "@supabase/supabase-js";

export async function pointsSummary(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from("points_ledger").select("amount, status, available_at").eq("user_id", userId);
  const now = Date.now();
  let pending = 0, available = 0, spent = 0;
  for (const row of data ?? []) {
    // Payout/conversion debits are negative rows with status 'consumed'
    // (written by /api/payouts/request against Available). They offset
    // Available — without this, a successful payout would not reduce the
    // spendable balance and the same points could be requested twice.
    // (Bug found + fixed 26 Nov 2026; no payout had succeeded before it.)
    if (row.status === "consumed" && row.amount < 0) { spent += row.amount; continue; }
    // Effective balance: a pending row whose hold has passed counts as
    // Available (date-aware, read-only — the stored status is not flipped).
    const due = row.status === "available" ||
      (row.status === "pending" && row.available_at && new Date(row.available_at).getTime() <= now);
    if (due) available += row.amount;
    else if (row.status === "pending") pending += row.amount;
  }
  return { pending, available: Math.max(0, available + spent) };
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
 * Token approval under Emmanuel's model (reformulated 26 Nov 2026):
 * settled ad revenue approves tokens at FACE value (a token's face is one
 * point = usdtPerPoint from the conversion anchor). Approved tokens then
 * convert, and the user is CREDITED 45% of the converted amount — Blaze's
 * share is taken at conversion. So:
 *   approvableTokens  = floor(settledUsd / usdtPerPoint)
 *   creditablePoints  = floor(settledUsd * 0.45 / usdtPerPoint)
 *   creditedPoints    = points already credited from token conversions
 *                       (points_ledger rows with source_ref "token:<id>")
 *   remainingCredit   = creditablePoints - creditedPoints
 * Example (Emmanuel's): $1.00 settled, 3,000 tokens due -> 2,000 tokens
 * approved at face, credited = 45% x 2,000 = 900 points; the whole 3,000
 * still convert (see settleTokens), the excess simply adds no credit —
 * tokens can never be paid faster than the revenue that backs them.
 *
 * BOOTSTRAP POOL (Emmanuel, 3 Dec 2026; migration-018): a $50 seed pool
 * in admin_settings 'bootstrap_pool' backs settlement before real
 * revenue ramps. Draws are recorded as revenue_records rows TAGGED
 * network 'bootstrap' / source_ref 'bootstrap:%' — the exact test Part
 * 10's Overview attribution query is fixed on — and are partitioned out
 * here, so settledUsd stays AD REVENUE ONLY, byte-for-byte, for every
 * reader (admin totals, the tournament fund's accrual, this function's
 * own settledUsd field). Capacity is computed on
 * effectiveUsd = settledUsd + poolAttributedUsd: the same face-value
 * approval and 45% credit, over the wider backing. A user with no pool
 * attribution gets exactly the pre-pool figures.
 */
export async function approvalCapacity(svc: SupabaseClient, userId: string) {
  const { data: rev } = await svc.from("revenue_records").select("settled_usd, network, source_ref").eq("user_id", userId);
  let settledUsd = 0, poolAttributedUsd = 0;
  for (const r of rev ?? []) {
    const usd = Number(r.settled_usd || 0);
    // The bootstrap test, identical to Part 10's fixed attribution
    // query: network = 'bootstrap' OR source_ref LIKE 'bootstrap:%'.
    if (r.network === "bootstrap" || (typeof r.source_ref === "string" && r.source_ref.startsWith("bootstrap:"))) poolAttributedUsd += usd;
    else settledUsd += usd;
  }
  const effectiveUsd = settledUsd + poolAttributedUsd;
  const { data: conv } = await svc.from("admin_settings").select("value").eq("key", "conversion").maybeSingle();
  const usdt = typeof conv?.value?.usdt === "number" ? conv.value.usdt : 0.5;
  const pts = typeof conv?.value?.points === "number" ? conv.value.points : 1000;
  const usdtPerPoint = usdt / pts;
  const approvableTokens = usdtPerPoint > 0 ? Math.floor(effectiveUsd / usdtPerPoint) : 0;
  const creditablePoints = usdtPerPoint > 0 ? Math.floor((effectiveUsd * 0.45) / usdtPerPoint) : 0;
  const { data: creditedRows } = await svc
    .from("points_ledger").select("amount")
    .eq("user_id", userId).like("source_ref", "token:%");
  const creditedPoints = (creditedRows ?? []).reduce((sum, r) => sum + Number(r.amount || 0), 0);
  return {
    settledUsd,
    poolAttributedUsd,
    effectiveUsd,
    usdtPerPoint,
    approvableTokens,
    creditablePoints,
    creditedPoints,
    remainingCreditPoints: Math.max(0, creditablePoints - creditedPoints),
  };
}

/**
 * Convert a user's due tokens into points under Emmanuel's model:
 * revenue approves tokens at face value; the user is credited 45% of the
 * converted amount. Settlement SWEEPS all due token rows (oldest first):
 * every due row is marked converted, and points are credited per row at
 * 45% of its amount until the user's remaining credit (45% of their
 * settled revenue, minus what they were already credited) runs out —
 * rows past that point convert with no credit, so a batch like
 * 3,000 tokens against $1 of revenue converts in full and credits
 * exactly 900 points. Idempotent via the unique points
 * source_ref "token:<id>".
 *
 * In revenue mode the backing base includes bootstrap-pool attribution
 * (see the draw in the revenue branch below and approvalCapacity): a
 * batch whose face exceeds the user's ad-revenue backing draws the
 * shortfall from the seed pool first, then settles by the same rules.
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
 * earned, crediting a percentage of the token amount as points — 45%
 * originally, trimmed to 20% on 26 Nov 2026 so interim credit stays closer
 * to what users' ads plausibly generate. When Part 8 revenue lands, set
 * the setting to {"mode": "revenue"}: approval becomes fully revenue-gated
 * under Emmanuel's formulation (face-value approval, 45% credited).
 */
export async function getTokenSettlement(svc: SupabaseClient): Promise<TokenSettlement> {
  const { data } = await svc.from("admin_settings").select("value").eq("key", "token_settlement").maybeSingle();
  const v = (data?.value ?? {}) as { mode?: string; auto_after_hours?: number; credit_percent?: number };
  return {
    mode: v.mode === "revenue" ? "revenue" : "timed_auto",
    autoAfterHours: typeof v.auto_after_hours === "number" ? v.auto_after_hours : 0,
    creditPercent: typeof v.credit_percent === "number" ? v.credit_percent : 20,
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
  const { data: due } = await svc
    .from("tokens_ledger")
    .select("id, kind, amount")
    .eq("user_id", userId)
    .eq("status", "pending")
    .lte("available_at", new Date().toISOString())
    .order("created_at", { ascending: true });
  if (!due || due.length === 0) return;
  let cap = await approvalCapacity(svc, userId);
  // BOOTSTRAP POOL draw (migration-018): if this batch's face value is
  // not fully backed by the user's effective backing (settled ad revenue
  // + earlier pool attribution, net of the face of tokens they already
  // converted), ask the pool to cover the shortfall BEFORE capacity is
  // finalised — attribution happens here, at settlement time, in
  // proportion to the face value of the tokens being settled. The draw
  // is serialised inside draw_bootstrap_pool (one global advisory lock:
  // the sum attributed across all users can never exceed the pool's
  // total_usd; a per-batch unique ref stops a concurrent settle of this
  // same user double-attributing one batch). ANY failure — pool
  // inactive, pool exhausted, migration not run yet — grants 0 and
  // settlement continues as pure revenue mode: no cliff, no error.
  const batchFaceUsd = due.reduce((s, r) => s + Number(r.amount || 0), 0) * cap.usdtPerPoint;
  const { converted } = await tokensSummary(svc, userId);
  const convertedFaceUsd = converted * cap.usdtPerPoint;
  const availableBackingUsd = Math.max(0, cap.effectiveUsd - convertedFaceUsd);
  const shortfallUsd = Math.round((batchFaceUsd - availableBackingUsd) * 10000) / 10000;
  if (shortfallUsd > 0) {
    let granted = 0;
    try {
      const { data: g, error: rpcErr } = await svc.rpc("draw_bootstrap_pool", {
        p_user: userId, p_amount: shortfallUsd, p_ref: `bootstrap:settle:${due[0].id}`,
      });
      const gv = typeof g === "number" ? g : typeof g === "string" ? Number(g) : 0;
      if (!rpcErr && Number.isFinite(gv) && gv > 0) granted = gv;
    } catch { granted = 0; }
    if (granted > 0) cap = await approvalCapacity(svc, userId);
  }
  // No backing at all — no settled ad revenue and the pool granted
  // nothing -> nothing is approved, nothing converts. Exactly the
  // pre-pool revenue-mode rule.
  if (cap.effectiveUsd <= 0) return;
  let remainingCredit = cap.remainingCreditPoints;
  for (const row of due ?? []) {
    const credit = Math.max(0, Math.min(Math.floor(row.amount * 0.45), remainingCredit));
    if (credit > 0) {
      const { error: insErr } = await svc.from("points_ledger").insert({
        user_id: userId, kind: row.kind, amount: credit,
        status: "available", available_at: new Date().toISOString(),
        source_ref: `token:${row.id}`,
      });
      if (insErr && !String(insErr.message).includes("duplicate")) continue;
      remainingCredit -= credit;
    }
    await svc.from("tokens_ledger").update({ status: "converted" }).eq("id", row.id).eq("status", "pending");
  }
}
