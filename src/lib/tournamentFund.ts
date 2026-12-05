import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Weekly tournament fund (Part 7, Emmanuel's order 3 Dec 2026).
 *
 * Every settled-revenue record (revenue_records.settled_usd) splits three
 * ways per admin_settings key "tournament_fund":
 *   { player_pct: 45, tournament_pct: 10, margin_pct: 45 }  (DEFAULTS)
 * The percentages are admin-adjustable and are read from the setting on
 * every sync — the values in code are fallbacks only, never the source of
 * truth. The player share's mechanics live in src/lib/accounts.ts and are
 * NOT touched by this module: the fund takes its tournament_pct of settled
 * revenue alongside, in its own ledger (tournament_fund_ledger), and never
 * changes conversion maths.
 *
 * Accrual is idempotent: settled records with no accrual entry yet get
 * one (source_ref "revenue:<record id>", unique — a duplicate is
 * ignored), snapshotting the tournament_pct in force at sync time, so
 * later percentage changes never rewrite history. Since Security Review
 * M5 (3 Dec 2026) the sync + finalisation run inside the
 * finalize_tournament() SQL function (migration-025), called daily by
 * the /api/tournament/finalize cron — NOT on any request path. The TS
 * sync below remains only for the admin read surface.
 *
 * A week's prize pool = the fund balance at that week's start
 * (Mon 00:00 UTC): all accruals + seeds effective before the week start,
 * minus the pools allocated to earlier weeks. When a week completes, the
 * SQL function FINALISES it in one transaction: the pool is allocated out
 * of the fund (ledger entry, effective at the week's start so later
 * balances subtract it), the results are written to tournaments /
 * tournament_results, and each winner's USDT prize is queued as a
 * payout_requests row (method "usdt", amount_points 0 — prizes are not
 * points; rejecting one in the admin queue refunds 0 points) for the
 * existing Part 9/10 admin payout queue to approve and pay. No new
 * payment rails.
 *
 * Seeding / override: admin_settings key "tournament_pool_override_usdt"
 * (number > 0) replaces the derived pool for the CURRENT week (display and
 * that week's finalisation) — the manual seed lever. Fund "seed" ledger
 * entries (kind "seed", added by an admin) count into the balance like
 * accruals.
 *
 * If the ledger table does not exist yet (migration-019 not run), every
 * function degrades quietly and callers fall back to the legacy
 * hand-set tournament_pool_usdt behaviour — the tournament never breaks.
 */

// Established top-20 prize split — % of the weekly pool, sums to 100%.
export const TOURNAMENT_SPLIT = [22, 14, 11, 9, 7, 6, 5, 4, 3.5, 3, 2.5, 2.2, 2, 1.8, 1.6, 1.4, 1.2, 1.1, 0.9, 0.8];

export type TournamentFundConfig = { playerPct: number; tournamentPct: number; marginPct: number };

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Monday 00:00 UTC of the week containing `d`, and the next Monday. */
export function weekBounds(d: Date) {
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const offset = (start.getUTCDay() + 6) % 7; // days since Monday
  start.setUTCDate(start.getUTCDate() - offset);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 7);
  return { start, end };
}

const dateStr = (d: Date) => d.toISOString().slice(0, 10);

function pct(v: unknown, fallback: number) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : fallback;
}

/** Split config from admin_settings "tournament_fund"; defaults 45/10/45. */
export async function getTournamentFundConfig(svc: SupabaseClient): Promise<TournamentFundConfig> {
  const { data } = await svc.from("admin_settings").select("value").eq("key", "tournament_fund").maybeSingle();
  const v = (data?.value ?? {}) as { player_pct?: unknown; tournament_pct?: unknown; margin_pct?: unknown };
  return {
    playerPct: pct(v.player_pct, 45),
    tournamentPct: pct(v.tournament_pct, 10),
    marginPct: pct(v.margin_pct, 45),
  };
}

/** Manual seed/override pool for the current week, or null when unset. */
export async function getTournamentPoolOverride(svc: SupabaseClient): Promise<number | null> {
  const { data } = await svc.from("admin_settings").select("value").eq("key", "tournament_pool_override_usdt").maybeSingle();
  return typeof data?.value === "number" && data.value > 0 ? data.value : null;
}

/**
 * Append accrual entries for settled-revenue records not yet accrued.
 * Returns false when the ledger table is unavailable (migration not run).
 */
export async function syncTournamentFund(svc: SupabaseClient): Promise<boolean> {
  const cfg = await getTournamentFundConfig(svc);

  type RevRow = { id: string; settled_usd: number; created_at: string };
  const rev: RevRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await svc
      .from("revenue_records").select("id, settled_usd, created_at")
      .gt("settled_usd", 0)
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) return false;
    rev.push(...((data ?? []) as RevRow[]));
    if (!data || data.length < 1000) break;
  }
  if (rev.length === 0) return true;

  const seen = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await svc
      .from("tournament_fund_ledger").select("source_ref")
      .eq("kind", "accrual")
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) return false; // table missing — degrade quietly
    for (const r of data ?? []) if (r.source_ref) seen.add(r.source_ref as string);
    if (!data || data.length < 1000) break;
  }

  for (const r of rev) {
    const ref = `revenue:${r.id}`;
    if (seen.has(ref)) continue;
    const amount = round4((Number(r.settled_usd) * cfg.tournamentPct) / 100);
    if (amount <= 0) continue;
    const { error } = await svc.from("tournament_fund_ledger").insert({
      kind: "accrual",
      amount_usd: amount,
      pct: cfg.tournamentPct,
      source_ref: ref,
      effective_at: r.created_at,
    });
    if (error && !String(error.message).includes("duplicate")) return false;
  }
  return true;
}

/** Fund balance (USDT) from entries effective strictly before `at`. */
export async function fundBalanceAt(svc: SupabaseClient, at: Date): Promise<number | null> {
  let total = 0;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await svc
      .from("tournament_fund_ledger").select("amount_usd")
      .lt("effective_at", at.toISOString())
      .order("effective_at", { ascending: true })
      .range(from, from + 999);
    if (error) return null;
    for (const r of data ?? []) total += Number(r.amount_usd || 0);
    if (!data || data.length < 1000) break;
  }
  return round2(total);
}

export type WeekPool = { poolUsdt: number; source: "finalised" | "override" | "fund" };

/**
 * The pool for the week starting at `weekStart`: the finalised figure if
 * the week is closed, the manual override if this is the current week and
 * one is set, otherwise the fund balance at the week's start.
 */
export async function poolForWeek(svc: SupabaseClient, weekStart: Date, now = new Date()): Promise<WeekPool | null> {
  const { data: t } = await svc
    .from("tournaments").select("prize_pool_usdt")
    .eq("week_start", dateStr(weekStart)).maybeSingle();
  if (t && typeof t.prize_pool_usdt === "number") {
    return { poolUsdt: round2(Number(t.prize_pool_usdt)), source: "finalised" };
  }
  const { start: currentStart } = weekBounds(now);
  if (weekStart.getTime() === currentStart.getTime()) {
    const override = await getTournamentPoolOverride(svc);
    if (override !== null) return { poolUsdt: round2(override), source: "override" };
  }
  const bal = await fundBalanceAt(svc, weekStart);
  if (bal === null) return null;
  return { poolUsdt: Math.max(0, bal), source: "fund" };
}

export type RankedRow = { userId: string; totalScore: number; gamesPlayed: number };

/**
 * @deprecated Superseded by the finalize_tournament() SQL function
 * (migration-025, Security Review M5): finalisation now runs atomically
 * in the database from the daily cron, never from a request path. This
 * TS version is kept only as a reference implementation — do not wire it
 * back into a route. (It also does NOT exclude flagged/test accounts;
 * the SQL function and aggregateWeek both do.)
 *
 * Finalise every completed week that has ranked players and no
 * tournaments row yet, oldest first (so allocations subtract in order):
 * allocate the pool out of the fund, write tournaments +
 * tournament_results, and queue each winner's USDT prize in
 * payout_requests for the existing admin payout queue.
 * Returns the number of weeks finalised; -1 when the fund is unavailable.
 */
export async function finalizeCompletedWeeks(
  svc: SupabaseClient,
  aggregate: (start: Date, end: Date) => Promise<RankedRow[] | null>,
): Promise<number> {
  const ok = await syncTournamentFund(svc);
  if (!ok) return -1;

  // Earliest week worth visiting: the week of the first score or the
  // first revenue record, whichever is earlier (bounded to ~2 years).
  const bounds: Date[] = [];
  const { data: firstScore } = await svc.from("game_scores").select("created_at").order("created_at", { ascending: true }).limit(1);
  if (firstScore?.[0]?.created_at) bounds.push(new Date(firstScore[0].created_at));
  const { data: firstRev } = await svc.from("revenue_records").select("created_at").order("created_at", { ascending: true }).limit(1);
  if (firstRev?.[0]?.created_at) bounds.push(new Date(firstRev[0].created_at));
  if (bounds.length === 0) return 0;

  const { start: currentStart } = weekBounds(new Date());
  let cursor = weekBounds(new Date(Math.min(...bounds.map(b => b.getTime())))).start;
  let finalised = 0;

  while (cursor < currentStart && finalised < 104) {
    const weekStart = new Date(cursor);
    const weekEnd = new Date(weekStart); weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
    cursor = weekEnd;

    const { data: existing } = await svc
      .from("tournaments").select("id").eq("week_start", dateStr(weekStart)).maybeSingle();
    if (existing) continue;

    const ranked = await aggregate(weekStart, weekEnd);
    if (!ranked || ranked.length === 0) continue; // no players — pool stays in the fund

    const bal = await fundBalanceAt(svc, weekStart);
    if (bal === null) return -1;
    const pool = Math.max(0, bal);

    const { data: t, error: tErr } = await svc.from("tournaments").insert({
      week_start: dateStr(weekStart),
      week_end: dateStr(weekEnd),
      prize_pool_usdt: pool,
      status: "settled",
    }).select("id").single();
    if (tErr || !t) continue; // unique week_start guards races — someone else finalised it

    if (pool > 0) {
      await svc.from("tournament_fund_ledger").insert({
        kind: "pool_allocation",
        amount_usd: -pool,
        source_ref: `pool:${dateStr(weekStart)}`,
        week_start: dateStr(weekStart),
        effective_at: weekStart.toISOString(),
      });
    }

    const top = ranked.slice(0, 20);
    await svc.from("tournament_results").insert(top.map((r, i) => ({
      tournament_id: t.id,
      user_id: r.userId,
      rank: i + 1,
      total_score: r.totalScore,
      prize_usdt: pool > 0 ? round2(pool * (TOURNAMENT_SPLIT[i] / 100)) : 0,
    })));

    if (pool > 0) {
      for (let i = 0; i < top.length; i++) {
        const prize = round2(pool * (TOURNAMENT_SPLIT[i] / 100));
        if (prize < 0.01) continue;
        const reference = `tournament:${dateStr(weekStart)}:${i + 1}`;
        const { data: dupe } = await svc.from("payout_requests").select("id").eq("reference", reference).maybeSingle();
        if (dupe) continue;
        await svc.from("payout_requests").insert({
          user_id: top[i].userId,
          method: "usdt",
          amount_points: 0,
          amount_value: prize,
          destination: {
            source: "tournament",
            week_start: dateStr(weekStart),
            rank: i + 1,
            note: "Weekly tournament prize (USDT) — pay to the winner's USDT address.",
          },
          reference,
          status: "pending",
        });
      }
    }
    finalised++;
  }
  return finalised;
}
