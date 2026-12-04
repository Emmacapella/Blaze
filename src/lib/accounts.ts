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

export async function recordDevice(svc: SupabaseClient, userId: string, fingerprint: string, userAgent: string, cookieHash?: string | null) {
  if (!fingerprint) return;
  const row: Record<string, unknown> = {
    user_id: userId, fingerprint_hash: fingerprint, user_agent: userAgent.slice(0, 300), last_seen_at: new Date().toISOString(),
  };
  // Server-issued device cookie binding (migration-027). Only set
  // when the caller has a hash that belongs to this user — a hash
  // bound to someone else must never be overwritten by a login.
  if (cookieHash) row.cookie_hash = cookieHash;
  await svc.from("devices").upsert(row, { onConflict: "fingerprint_hash" });
}

/** Which account, if any, a server-issued device cookie belongs to. */
export async function deviceUserByCookie(svc: SupabaseClient, cookieHash: string) {
  if (!cookieHash) return null;
  const { data } = await svc.from("devices").select("user_id").eq("cookie_hash", cookieHash).maybeSingle();
  return data?.user_id ?? null;
}

/**
 * Record a NON-suspending review flag for admin (Security Review,
 * 3 Dec 2026 — H1): the account keeps playing; a human reviews.
 * The first reason sticks (later signals don't overwrite it).
 * No-ops silently until migration-027 adds the columns.
 */
export async function flagForReview(svc: SupabaseClient, userId: string, reason: string) {
  await svc
    .from("profiles")
    .update({ review_flag: true, review_reason: reason })
    .eq("id", userId)
    .eq("review_flag", false);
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

/** Bootstrap pool config (admin_settings key "bootstrap_pool"). */
export type BootstrapPoolConfig = {
  totalUsd: number;
  active: boolean;
  /** Admin-set estimate of gross ad revenue per token, used only until
   *  the first recorded period provides actuals. 0 = no fallback. */
  fallbackUsdPerToken: number;
  /** Conservative haircut applied to every estimate (0.25 = recognise
   *  75%): estimation overshoot is the float's only leak — an advance
   *  above the revenue that eventually lands stays outstanding against
   *  the pool until future recorded revenue repays it. */
  estimateHaircut: number;
};

export async function getBootstrapPoolConfig(svc: SupabaseClient): Promise<BootstrapPoolConfig> {
  const { data } = await svc.from("admin_settings").select("value").eq("key", "bootstrap_pool").maybeSingle();
  const v = (data?.value ?? {}) as { total_usd?: unknown; active?: unknown; fallback_usd_per_token?: unknown; estimate_haircut?: unknown };
  return {
    totalUsd: typeof v.total_usd === "number" && v.total_usd >= 0 ? v.total_usd : 0,
    active: v.active === true,
    fallbackUsdPerToken: typeof v.fallback_usd_per_token === "number" && v.fallback_usd_per_token >= 0 ? v.fallback_usd_per_token : 0,
    estimateHaircut: typeof v.estimate_haircut === "number" ? Math.min(0.9, Math.max(0, v.estimate_haircut)) : 0.25,
  };
}

const dayAfterIso = (dateStr: string) => new Date(Date.parse(`${dateStr}T00:00:00Z`) + 86400000).toISOString();

/**
 * Estimated revenue a user has GENERATED but which is not yet recorded
 * (FLOAT MODE estimation). The rate comes from the most recent recorded
 * period's actuals — the same pro-rata basis the recording rounds use:
 *   rate = (settled revenue recorded for the latest record_date)
 *          / (tokens earned by everyone in that period's window)
 * where the window runs from the day after the previous record_date to
 * the latest record_date inclusive. Before any period is recorded (or
 * if its window saw no tokens), the pool config's fallback rate stands
 * in. The user's unrecorded tokens are everything they earned after
 * the latest period closed (rejected tokens never count). Recognised
 * estimate = rate x unrecordedTokens x (1 - estimateHaircut).
 */
export async function estimatedRevenue(
  svc: SupabaseClient,
  userId: string,
  pool: BootstrapPoolConfig,
): Promise<{ estimateUsd: number; rateUsdPerToken: number; unrecordedTokens: number }> {
  if (!pool.active) return { estimateUsd: 0, rateUsdPerToken: 0, unrecordedTokens: 0 };
  const { data: revRows } = await svc.from("revenue_records").select("settled_usd, record_date");
  const byDate = new Map<string, number>();
  for (const r of revRows ?? []) {
    const d = String(r.record_date);
    byDate.set(d, (byDate.get(d) ?? 0) + Number(r.settled_usd || 0));
  }
  const dates = [...byDate.keys()].sort();
  const latest = dates.length > 0 ? dates[dates.length - 1] : null;
  const prev = dates.length > 1 ? dates[dates.length - 2] : null;
  let rate: number | null = null;
  if (latest) {
    const from = prev ? dayAfterIso(prev) : "1970-01-01T00:00:00.000Z";
    const to = dayAfterIso(latest);
    const { data: win } = await svc
      .from("tokens_ledger").select("amount")
      .neq("status", "rejected")
      .gte("created_at", from).lt("created_at", to);
    const winTokens = (win ?? []).reduce((s, r) => s + Number(r.amount || 0), 0);
    if (winTokens > 0) rate = (byDate.get(latest) ?? 0) / winTokens;
  }
  const rateUsdPerToken = rate ?? pool.fallbackUsdPerToken;
  const unrecordedFrom = latest ? dayAfterIso(latest) : "1970-01-01T00:00:00.000Z";
  const { data: unrec } = await svc
    .from("tokens_ledger").select("amount")
    .eq("user_id", userId)
    .neq("status", "rejected")
    .gte("created_at", unrecordedFrom);
  const unrecordedTokens = (unrec ?? []).reduce((s, r) => s + Number(r.amount || 0), 0);
  const estimateUsd = Math.round(rateUsdPerToken * unrecordedTokens * (1 - pool.estimateHaircut) * 10000) / 10000;
  return { estimateUsd, rateUsdPerToken, unrecordedTokens };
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
 * approved at face, credited = 45% x 2,000 = 900 points; tokens past
 * capacity stay pending (see settleTokens) — tokens can never be paid
 * faster than the revenue that backs them.
 *
 * BOOTSTRAP POOL — FLOAT MODE (Emmanuel's ruling, 3 Dec 2026;
 * migrations 018 + 019): the pool is a REVOLVING ADVANCE against
 * revenue a player has generated but which is not yet recorded — not a
 * subsidy, and it never backs token FACE value. Capacity is computed
 * on effectiveUsd = settledUsd + outstandingAdvance, where
 * outstandingAdvance = max(0, advanceDrawn - settledUsd): recorded
 * revenue repays the user's advance FIRST (the float revolves), so
 * effectiveUsd = max(settledUsd, advanceDrawn). Draws live in
 * bootstrap_pool_ledger — NEVER in revenue_records — so settledUsd
 * stays AD REVENUE ONLY for every reader (admin totals, the tournament
 * fund's accrual, this function's own settledUsd field).
 * estimatedUnrecordedUsd is the recognised estimate of what the user's
 * post-period tokens have generated (see estimatedRevenue below); it
 * is NOT in effectiveUsd until settleTokens actually draws it.
 */
export async function approvalCapacity(svc: SupabaseClient, userId: string) {
  const { data: rev } = await svc.from("revenue_records").select("settled_usd").eq("user_id", userId);
  const settledUsd = (rev ?? []).reduce((sum, r) => sum + Number(r.settled_usd || 0), 0);
  // Gross advances drawn by this user from the pool. A missing ledger
  // table — migration-018 not run yet — reads as zero, so capacity
  // degrades to pure revenue mode.
  const { data: poolRows } = await svc.from("bootstrap_pool_ledger").select("amount_usd").eq("user_id", userId);
  const poolAttributedUsd = (poolRows ?? []).reduce((sum, r) => sum + Number(r.amount_usd || 0), 0);
  const poolOutstandingUsd = Math.max(0, poolAttributedUsd - settledUsd);
  const effectiveUsd = settledUsd + poolOutstandingUsd;
  const poolCfg = await getBootstrapPoolConfig(svc);
  const est = await estimatedRevenue(svc, userId, poolCfg);
  const estimatedUnrecordedUsd = est.estimateUsd;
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
    poolAdvanceDrawnUsd: poolAttributedUsd,
    poolOutstandingUsd,
    estimatedUnrecordedUsd,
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
 * converted amount. Settlement sweeps due token rows oldest first,
 * crediting each row's full 45% while the user's remaining credit
 * (45% of their effective backing, minus what they were already
 * credited) covers it — so 3,000 tokens against $1 of revenue credits
 * exactly 900 points across the first 2,000 tokens. Rows beyond
 * capacity stay PENDING (Emmanuel's float-mode ruling, 3 Dec 2026 —
 * they are not converted at zero credit, so later revenue can still
 * settle them in full). Idempotent via the unique points
 * source_ref "token:<id>".
 *
 * In revenue mode the backing base is recorded settled revenue plus
 * any outstanding bootstrap-pool advance (FLOAT MODE: the pool
 * advances against estimated generated-but-unrecorded revenue, and
 * recorded revenue repays the advance first — see approvalCapacity
 * and the draw in the revenue branch below).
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
    // Missing auto_after_hours defaults to 3 hours — the seeded value.
    // (Security Review L4: this used to fall back to 0 = instant
    // conversion if the key was ever dropped from the setting.)
    autoAfterHours: typeof v.auto_after_hours === "number" ? v.auto_after_hours : 3,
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
  // BOOTSTRAP POOL — FLOAT draw (migrations 018 + 019): the pool
  // advances the user against ESTIMATED generated-but-unrecorded
  // revenue only — never against token face value. Desired backing is
  // recorded revenue + the recognised estimate; the draw covers only
  // the shortfall above the backing already secured, and never more
  // than this batch needs to settle in full. The draw is serialised
  // inside draw_bootstrap_pool (one global advisory lock: the sum of
  // OUTSTANDING advances — draws net of each user's recorded revenue,
  // which repays the float first — can never exceed the pool's
  // total_usd; a per-batch unique ref stops a concurrent settle of
  // this same user double-drawing one batch). ANY failure — pool
  // inactive, float exhausted, migrations not run yet — grants 0 and
  // settlement continues as pure revenue mode: no cliff, no error.
  const batchCreditPoints = due.reduce((s, r) => s + Math.floor(Number(r.amount || 0) * 0.45), 0);
  const backingForBatchUsd = cap.usdtPerPoint > 0
    ? ((cap.creditedPoints + batchCreditPoints) * cap.usdtPerPoint) / 0.45
    : 0;
  const desiredUsd = Math.min(
    cap.settledUsd + cap.estimatedUnrecordedUsd,
    Math.max(cap.effectiveUsd, backingForBatchUsd),
  );
  const shortfallUsd = Math.round((desiredUsd - cap.effectiveUsd) * 10000) / 10000;
  if (shortfallUsd > 0) {
    let granted = 0;
    try {
      const { data: g, error: rpcErr } = await svc.rpc("draw_bootstrap_pool", {
        p_user: userId, p_amount: shortfallUsd, p_ref: `settle:${due[0].id}`,
      });
      const gv = typeof g === "number" ? g : typeof g === "string" ? Number(g) : 0;
      if (!rpcErr && Number.isFinite(gv) && gv > 0) granted = gv;
    } catch { granted = 0; }
    if (granted > 0) cap = await approvalCapacity(svc, userId);
  }
  // No backing at all — no settled ad revenue and no advance secured
  // -> nothing is approved, nothing converts. Exactly the pure
  // revenue-mode rule.
  if (cap.effectiveUsd <= 0) return;
  let remainingCredit = cap.remainingCreditPoints;
  for (const row of due ?? []) {
    // FLOAT sweep: a row converts only when its FULL 45% credit is
    // covered by remaining capacity. A row beyond capacity stays
    // PENDING — it is not burned at zero or partial credit — so when
    // more revenue is recorded (or a further advance lands) it can
    // still settle in full. Rows are oldest-first, so the first
    // uncoverable row stops the sweep and order is preserved. (A row
    // whose full credit is 0 — 1-2 tokens — converts clean as before.)
    const fullCredit = Math.floor(Number(row.amount || 0) * 0.45);
    if (fullCredit > remainingCredit) break;
    if (fullCredit > 0) {
      const { error: insErr } = await svc.from("points_ledger").insert({
        user_id: userId, kind: row.kind, amount: fullCredit,
        status: "available", available_at: new Date().toISOString(),
        source_ref: `token:${row.id}`,
      });
      if (insErr && !String(insErr.message).includes("duplicate")) continue;
      remainingCredit -= fullCredit;
    }
    await svc.from("tokens_ledger").update({ status: "converted" }).eq("id", row.id).eq("status", "pending");
  }
}
