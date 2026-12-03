import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";
import {
  getTournamentFundConfig,
  getTournamentPoolOverride,
  syncTournamentFund,
  fundBalanceAt,
  poolForWeek,
  weekBounds,
} from "@/lib/tournamentFund";

export const dynamic = "force-dynamic";

// GET /api/admin/tournament-fund — Part 7's read surface for Part 10's
// /admin display: the split config (admin_settings "tournament_fund"),
// the live fund balance, this week's derived pool (+ manual override),
// and the most recent fund-ledger entries. Admin-only (requireAdmin);
// read-only — settings are written through Part 10's settings route.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const synced = await syncTournamentFund(svc);
  if (!synced) {
    return NextResponse.json({
      configured: false,
      note: "tournament_fund_ledger is unavailable — run supabase/migration-019-tournament-fund.sql.",
    });
  }

  const now = new Date();
  const { start: weekStart } = weekBounds(now);
  const [config, override, balance, pool] = await Promise.all([
    getTournamentFundConfig(svc),
    getTournamentPoolOverride(svc),
    fundBalanceAt(svc, now),
    poolForWeek(svc, weekStart, now),
  ]);

  const { data: recent } = await svc
    .from("tournament_fund_ledger")
    .select("kind, amount_usd, pct, source_ref, week_start, effective_at, created_at")
    .order("created_at", { ascending: false })
    .limit(30);

  return NextResponse.json({
    configured: true,
    config: {
      player_pct: config.playerPct,
      tournament_pct: config.tournamentPct,
      margin_pct: config.marginPct,
      settingsKey: "tournament_fund",
    },
    fundBalanceUsdt: balance,
    currentWeek: {
      weekStart: weekStart.toISOString(),
      poolUsdt: pool?.poolUsdt ?? null,
      poolSource: pool?.source ?? null,
      overrideUsdt: override,
      overrideKey: "tournament_pool_override_usdt",
    },
    recentLedger: recent ?? [],
  });
}
