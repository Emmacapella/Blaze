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
  const { data: ledger } = await svc.from("points_ledger").select("amount, status, available_at");
  const now = Date.now();
  let pending = 0, available = 0, spent = 0;
  for (const row of ledger ?? []) {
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

  // Bootstrap pool (Emmanuel-approved launch seed, built by Part 8): a
  // fixed pot of real money in admin_settings 'bootstrap_pool'
  // {total_usd, active}. Pool money is NOT ad revenue — it is never mixed
  // into the revenue totals above or the tournament fund (the 45/10/45
  // split applies to ad revenue only).
  //
  // BOOTSTRAP ATTRIBUTION QUERY — Part 8 attributes pool draws to users as
  // tagged revenue_records rows: network = 'bootstrap' OR source_ref
  // starting 'bootstrap:'. "Attributed" below is the settled_usd sum of
  // those rows (pool capacity already drawn to users). If Part 8 finalises
  // a different marker, this query is the ONE place to change.
  const { data: poolRow } = await svc
    .from("admin_settings")
    .select("value")
    .eq("key", "bootstrap_pool")
    .maybeSingle();
  const poolRaw = (poolRow?.value ?? {}) as Record<string, unknown>;
  const poolTotalUsd = typeof poolRaw.total_usd === "number" ? poolRaw.total_usd : 50;
  const poolActive = typeof poolRaw.active === "boolean" ? poolRaw.active : true;
  const { data: bootstrapRows } = await svc
    .from("revenue_records")
    .select("settled_usd")
    .or("network.eq.bootstrap,source_ref.like.bootstrap:%");
  const poolAttributedUsd = (bootstrapRows ?? []).reduce((s, r) => s + Number(r.settled_usd || 0), 0);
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
    bootstrapPool,
  });
}
