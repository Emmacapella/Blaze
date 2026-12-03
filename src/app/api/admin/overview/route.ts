import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";
import { getTokenSettlement } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// GET /api/admin/overview — headline numbers for the admin dashboard.
// Admin-only (requireAdmin). Aggregates are computed server-side from the
// real tables; nothing here is ever returned to non-admins.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { count: totalUsers } = await svc
    .from("profiles")
    .select("id", { count: "exact", head: true });

  // Points outstanding, using the same effective-balance rule as
  // pointsSummary (pending rows past their hold count as Available;
  // negative 'consumed' rows offset Available), summed across all users.
  const { data: ledger } = await svc.from("points_ledger").select("amount, status, available_at, kind");
  const now = Date.now();
  let pending = 0, available = 0, spent = 0, prizePointsPaid = 0;
  for (const row of ledger ?? []) {
    if (row.kind === "tournament_prize" && Number(row.amount) > 0) prizePointsPaid += Number(row.amount);
    if (row.status === "consumed" && row.amount < 0) { spent += row.amount; continue; }
    const due = row.status === "available" ||
      (row.status === "pending" && row.available_at && new Date(row.available_at).getTime() <= now);
    if (due) available += row.amount;
    else if (row.status === "pending") pending += row.amount;
  }

  const { data: tokenRows } = await svc.from("tokens_ledger").select("amount").eq("status", "pending");
  const tokensPending = (tokenRows ?? []).reduce((s, r) => s + Number(r.amount || 0), 0);

  const { data: payouts } = await svc
    .from("payout_requests")
    .select("amount_points, amount_value, method")
    .eq("status", "pending");
  const pendingPayouts = {
    count: (payouts ?? []).length,
    points: (payouts ?? []).reduce((s, r) => s + Number(r.amount_points || 0), 0),
    valueByMethod: (payouts ?? []).reduce<Record<string, number>>((acc, r) => {
      acc[r.method] = (acc[r.method] ?? 0) + Number(r.amount_value || 0);
      return acc;
    }, {}),
  };

  const { data: revenue } = await svc.from("revenue_records").select("estimated_usd, settled_usd");
  const revenueTotals = {
    estimatedUsd: (revenue ?? []).reduce((s, r) => s + Number(r.estimated_usd || 0), 0),
    settledUsd: (revenue ?? []).reduce((s, r) => s + Number(r.settled_usd || 0), 0),
  };

  const { count: flaggedUsers } = await svc
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("flagged", true);

  // Tournament fund (Emmanuel, 3 Dec): settled ad revenue splits three ways
  // per admin_settings 'tournament_fund' (default 45 player / 10 tournament
  // / 45 margin). The fund accrues ONLY from settled revenue; prizes are
  // points_ledger rows of kind 'tournament_prize' (credited by Part 7's
  // week-end flow), valued in USD at the live conversion anchor. All figures
  // are computed here server-side — nothing is taken from the client.
  const { data: fundRows } = await svc
    .from("admin_settings")
    .select("key, value")
    .in("key", ["tournament_fund", "conversion", "tournament_pool_usdt"]);
  const fundSettings = new Map((fundRows ?? []).map((r) => [r.key, r.value]));
  const splitRaw = (fundSettings.get("tournament_fund") ?? {}) as Record<string, unknown>;
  const split = {
    playerPct: typeof splitRaw.player_pct === "number" ? splitRaw.player_pct : 45,
    tournamentPct: typeof splitRaw.tournament_pct === "number" ? splitRaw.tournament_pct : 10,
    marginPct: typeof splitRaw.margin_pct === "number" ? splitRaw.margin_pct : 45,
  };
  const convRaw = (fundSettings.get("conversion") ?? {}) as Record<string, unknown>;
  const convPoints = typeof convRaw.points === "number" && convRaw.points > 0 ? convRaw.points : 1000;
  const convUsdt = typeof convRaw.usdt === "number" ? convRaw.usdt : 0.5;
  const usdtPerPoint = convUsdt / convPoints;
  const accruedUsd = revenueTotals.settledUsd * (split.tournamentPct / 100);
  const prizesPaidUsd = prizePointsPaid * usdtPerPoint;
  const fundBalanceUsd = Math.max(0, accruedUsd - prizesPaidUsd);
  const poolSetting = fundSettings.get("tournament_pool_usdt");
  const weekPoolUsd = typeof poolSetting === "number" && poolSetting > 0 ? poolSetting : fundBalanceUsd;
  // Current tournament week: Monday 00:00 UTC → next Monday 00:00 UTC
  // (same window the leaderboard uses).
  const nowDate = new Date();
  const weekStart = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate()));
  weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
  const weekEnd = new Date(weekStart.getTime() + 7 * 24 * 3600 * 1000);
  const tournamentFund = {
    split,
    settledRevenueUsd: revenueTotals.settledUsd,
    accruedUsd,
    prizesPaidPoints: prizePointsPaid,
    prizesPaidUsd,
    balanceUsd: fundBalanceUsd,
    weekPoolUsd,
    weekPoolSource: typeof poolSetting === "number" && poolSetting > 0 ? "setting" : "accrued",
    weekStart: weekStart.toISOString(),
    weekEnd: weekEnd.toISOString(),
  };

  // Bootstrap pool (Emmanuel-approved launch seed, built by Part 8): a
  // fixed pot of real money in admin_settings 'bootstrap_pool'
  // {total_usd, active}. Pool money is NOT ad revenue — it is never mixed
  // into the revenue totals above or the tournament fund (the 45/10/45
  // split applies to ad revenue only).
  //
  // BOOTSTRAP ATTRIBUTION QUERY — Part 8's final design (merged PR #111,
  // migration-018): pool draws live ONLY in the dedicated table
  // bootstrap_pool_ledger (amount_usd per draw), NEVER in revenue_records,
  // so every revenue figure above stays purely ad revenue. "Attributed"
  // below is the sum of all draw amounts. Until Emmanuel runs
  // migration-018 the table does not exist; the query then errors, data
  // is null and attributed reads 0 — the same graceful degradation
  // Part 8's settlement uses.
  const { data: poolRow } = await svc
    .from("admin_settings")
    .select("value")
    .eq("key", "bootstrap_pool")
    .maybeSingle();
  const poolRaw = (poolRow?.value ?? {}) as Record<string, unknown>;
  const poolTotalUsd = typeof poolRaw.total_usd === "number" ? poolRaw.total_usd : 50;
  const poolActive = typeof poolRaw.active === "boolean" ? poolRaw.active : true;
  const { data: bootstrapRows } = await svc
    .from("bootstrap_pool_ledger")
    .select("amount_usd");
  const poolAttributedUsd = (bootstrapRows ?? []).reduce((s, r) => s + Number(r.amount_usd || 0), 0);
  const bootstrapPool = {
    totalUsd: poolTotalUsd,
    attributedUsd: poolAttributedUsd,
    remainingUsd: Math.max(0, poolTotalUsd - poolAttributedUsd),
    active: poolActive,
    configured: poolRow != null,
  };

  return NextResponse.json({
    totalUsers: totalUsers ?? 0,
    flaggedUsers: flaggedUsers ?? 0,
    pointsOutstanding: { pending, available: Math.max(0, available + spent) },
    tokensPending,
    pendingPayouts,
    revenue: revenueTotals,
    tokenSettlement: await getTokenSettlement(svc),
    tournamentFund,
    bootstrapPool,
  });
}
