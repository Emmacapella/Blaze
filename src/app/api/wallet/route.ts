import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { approvalCapacity, settleTokens, tokensSummary, userFromToken } from "@/lib/accounts";
import { GAMES } from "@/lib/games";

export const dynamic = "force-dynamic";

// Wallet — the user's real tokens and points, straight from the ledgers.
//
// Identity comes ONLY from the verified Supabase access token in the
// Authorization header. No client-supplied user id is accepted or trusted.
//
// Token model: games/ads credit TOKENS (tokens_ledger, pending), and
// settleTokens (src/lib/accounts.ts) converts them into POINTS under the
// admin_settings "token_settlement" mode — TEMPORARY timed mode (settle a
// few hours after earning, at the configured credit percent) until real ad
// revenue lands, then revenue mode (1:1, only as far as the user's settled
// ad revenue approves via approvalCapacity).
// settleTokens runs first here, crediting approved due tokens into
// points_ledger (source_ref "token:<id>") and flipping those token rows to
// 'converted'. Only then are balances read, so the user sees settled state.
// The settled revenue amount itself is INTERNAL and is never returned.
//
// Points effective balance rule (read-only, date-aware): a 'pending' points
// row whose available_at has passed counts as Available, even though its
// stored status has not been flipped.
//   Available = sum('available' rows) + sum('pending' rows past available_at)
//   Pending   = sum('pending' rows not yet due)
// Negative 'consumed' rows are payout/conversion debits: they offset
// Available. Other stored statuses ('held', positive 'consumed') count
// in neither balance.
//
// Conversion rates come from admin_settings (key 'conversion'), never
// hardcoded in page maths. Fallback is the current anchor:
//   1,000 pts = 0.5 USDT = 1,854 MB  →  1 pt = 0.0005 USDT = 1.854 MB
const FALLBACK_CONVERSION = { points: 1000, usdt: 0.5, mb: 1854 };

type LedgerRow = {
  id: string;
  kind: string;
  amount: number;
  status: string;
  available_at: string | null;
  source_ref: string | null;
  created_at: string;
};

type TokenRow = {
  id: string;
  kind: string;
  amount: number;
  status: string;
  available_at: string | null;
  source_ref: string | null;
  created_at: string;
};

function effectiveStatus(row: LedgerRow, now: number): string {
  if (row.status === "pending" && row.available_at && new Date(row.available_at).getTime() <= now) {
    return "available";
  }
  return row.status;
}

export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Wallet is unavailable right now — please try again later." }, { status: 503 });
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  // Settle any due tokens into points BEFORE reading balances/history.
  await settleTokens(svc, user.id);

  // History windowing: the client starts with the latest 30 activity
  // entries and asks for a bigger limit as the player pages deeper
  // ("Show more"). Identity still comes only from the Bearer token
  // above — the limit is a page size, never an identity input.
  const rawLimit = Number(new URL(req.url).searchParams.get("activityLimit"));
  const activityLimit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(600, Math.max(30, Math.floor(rawLimit)))
    : 30;

  // Conversion rates from admin settings (fallback: current anchor).
  let conversion = FALLBACK_CONVERSION;
  const { data: convSetting } = await svc
    .from("admin_settings").select("value").eq("key", "conversion").maybeSingle();
  const v = convSetting?.value as { points?: unknown; usdt?: unknown; mb?: unknown } | null;
  if (v && typeof v.points === "number" && v.points > 0 &&
      typeof v.usdt === "number" && typeof v.mb === "number") {
    conversion = { points: v.points, usdt: v.usdt, mb: v.mb };
  }
  const usdtPerPoint = conversion.usdt / conversion.points;
  const mbPerPoint = conversion.mb / conversion.points;

  const { data, error } = await svc
    .from("points_ledger")
    .select("id, kind, amount, status, available_at, source_ref, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Could not load wallet" }, { status: 500 });

  const rows = (data ?? []) as LedgerRow[];
  const now = Date.now();

  let available = 0;
  let pending = 0;
  let spent = 0;
  for (const row of rows) {
    const eff = effectiveStatus(row, now);
    if (row.status === "consumed" && row.amount < 0) spent += row.amount;
    else if (eff === "available") available += row.amount;
    else if (eff === "pending") pending += row.amount;
  }
  // Payout/conversion debits (negative 'consumed' rows) offset Available.
  available = Math.max(0, available + spent);

  const history = rows.slice(0, 50).map((row) => ({
    kind: row.kind,
    amount: row.amount,
    status: effectiveStatus(row, now),
    availableAt: row.available_at,
    sourceRef: row.source_ref,
    createdAt: row.created_at,
  }));

  // Tokens: summary + approval capacity + latest rows. A missing tokens
  // table (migration not run yet) degrades to zeroes rather than failing
  // the whole wallet. settledUsd from approvalCapacity is deliberately
  // NOT exposed — only token counts leave the server.
  const tokens = await tokensSummary(svc, user.id);
  const cap = await approvalCapacity(svc, user.id);
  const approval = {
    approvableTokens: cap.approvableTokens,
    creditablePoints: cap.creditablePoints,
    creditedPoints: cap.creditedPoints,
    remainingCreditPoints: cap.remainingCreditPoints,
  };
  const { data: tokenData } = await svc
    .from("tokens_ledger")
    .select("id, kind, amount, status, available_at, source_ref, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(Math.max(50, activityLimit));
  const tokenHistory = ((tokenData ?? []) as TokenRow[]).map((row) => ({
    kind: row.kind,
    amount: row.amount,
    status: row.status,
    availableAt: row.available_at,
    createdAt: row.created_at,
  }));

  // ---------- Unified activity feed ----------
  // Emmanuel's requirement: ONE history recording everything — tokens,
  // points, conversions (USDT / naira / data), tournament prizes and
  // adjustments — not just the points ledger. Merged at read time from
  // tokens_ledger, points_ledger and payout_requests, newest first.
  // A token->points conversion appears once as a points credit whose
  // source_ref is "token:<id>"; the token rows themselves show as token
  // earnings (their status shows pending/converted). A payout is
  // represented by its payout_requests row (it carries the target value
  // and processing status); the matching points debit is skipped.
  type ActivityItem = {
    id: string;
    category: "tokens" | "points" | "conversion";
    label: string;
    amount: number;
    unit: "tokens" | "points";
    valueText?: string;
    status: string;
    createdAt: string;
  };
  const activity: ActivityItem[] = [];

  // Game labels for token/point earnings: source_ref is the game_scores id.
  const { data: scoreData } = await svc
    .from("game_scores")
    .select("id, game")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(Math.max(100, activityLimit));
  const gameByScoreId = new Map<string, string>();
  for (const sc of (scoreData ?? []) as { id: string; game: string }[]) {
    const label = (GAMES as Record<string, { label: string }>)[sc.game]?.label;
    if (label) gameByScoreId.set(sc.id, label);
  }

  const { data: payoutData } = await svc
    .from("payout_requests")
    .select("id, method, amount_points, amount_value, status, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(Math.max(50, activityLimit));
  type PayoutRow = { id: string; method: string; amount_points: number; amount_value: number | string; status: string; created_at: string };
  const payouts = (payoutData ?? []) as PayoutRow[];
  const payoutIds = new Set(payouts.map((p) => p.id));

  const MISSION_LABELS: Record<string, string> = {
    play5: "Play 5 games",
    play3games: "Play 3 different games",
    score2000: "Score 2,000 in one game",
  };
  for (const t of (tokenData ?? []) as TokenRow[]) {
    const game = t.source_ref ? gameByScoreId.get(t.source_ref) : undefined;
    const rewardLabel = t.source_ref?.startsWith("daily:")
      ? "Daily bonus"
      : t.source_ref?.startsWith("mission:")
        ? `Mission: ${MISSION_LABELS[t.source_ref.split(":")[1]] ?? t.source_ref.split(":")[1]}`
        : null;
    activity.push({
      id: `tok:${t.id}`,
      category: "tokens",
      label: rewardLabel ?? (t.kind === "earn_ad" ? "Ad reward" : game ? `Tokens earned — ${game}` : "Tokens earned"),
      amount: t.amount,
      unit: "tokens",
      status: t.status,
      createdAt: t.created_at,
    });
  }

  const KIND_LABEL: Record<string, string> = {
    earn_game: "Points earned",
    earn_ad: "Ad reward",
    tournament_prize: "Tournament prize",
    adjustment: "Adjustment",
  };
  const CONVERT_LABEL: Record<string, string> = {
    convert_usdt: "Converted to USDT",
    convert_data: "Converted to data",
    payout_naira: "Naira payout",
  };
  for (const row of rows) {
    const eff = effectiveStatus(row, now);
    if (row.source_ref && row.source_ref.startsWith("token:")) {
      activity.push({
        id: `pts:${row.id}`, category: "conversion",
        label: "Tokens converted to points",
        amount: row.amount, unit: "points", status: eff, createdAt: row.created_at,
      });
    } else if (CONVERT_LABEL[row.kind]) {
      if (row.source_ref && payoutIds.has(row.source_ref)) continue; // shown via payout_requests
      activity.push({
        id: `pts:${row.id}`, category: "conversion",
        label: CONVERT_LABEL[row.kind],
        amount: row.amount, unit: "points", status: eff, createdAt: row.created_at,
      });
    } else {
      activity.push({
        id: `pts:${row.id}`, category: "points",
        label: KIND_LABEL[row.kind] ?? "Points",
        amount: row.amount, unit: "points", status: eff, createdAt: row.created_at,
      });
    }
  }

  for (const p of payouts) {
    const val = Number(p.amount_value);
    const valueText = p.method === "usdt" ? `$${val.toFixed(2)}`
      : p.method === "naira" ? `\u20A6${val.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`
      : `${val.toLocaleString("en-NG")} MB`;
    activity.push({
      id: `pay:${p.id}`, category: "conversion",
      label: p.method === "usdt" ? "Conversion to USDT" : p.method === "naira" ? "Conversion to naira" : "Conversion to data",
      amount: -Math.abs(p.amount_points), unit: "points", valueText,
      status: p.status, createdAt: p.created_at,
    });
  }

  activity.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return NextResponse.json({
    activity: activity.slice(0, activityLimit),
    activityHasMore: activity.length > activityLimit,
    balances: {
      available,
      pending,
      total: available + pending,
      availableUsdt: +(available * usdtPerPoint).toFixed(4),
      availableMb: +(available * mbPerPoint).toFixed(2),
      pendingUsdt: +(pending * usdtPerPoint).toFixed(4),
      pendingMb: +(pending * mbPerPoint).toFixed(2),
    },
    conversion,
    tokens,
    approval,
    tokenHistory,
    history,
  });
}
