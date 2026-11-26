import { NextResponse } from "next/server";
import { createServiceSupabase, supabaseConfig } from "@/lib/supabase";
import { approvalCapacity, settleTokens, tokensSummary, userFromToken } from "@/lib/accounts";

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
// Other stored statuses ('consumed', 'held') count in neither balance.
//
// Conversion rates come from admin_settings (key 'conversion'), never
// hardcoded in page maths. Fallback is the current anchor:
//   1,000 pts = 0.5 USDT = 3,072 MB  →  1 pt = 0.0005 USDT = 3.072 MB
const FALLBACK_CONVERSION = { points: 1000, usdt: 0.5, mb: 3072 };

type LedgerRow = {
  kind: string;
  amount: number;
  status: string;
  available_at: string | null;
  source_ref: string | null;
  created_at: string;
};

type TokenRow = {
  kind: string;
  amount: number;
  status: string;
  available_at: string | null;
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
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  // Settle any due tokens into points BEFORE reading balances/history.
  await settleTokens(svc, user.id);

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
    .select("kind, amount, status, available_at, source_ref, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Could not load wallet" }, { status: 500 });

  const rows = (data ?? []) as LedgerRow[];
  const now = Date.now();

  let available = 0;
  let pending = 0;
  for (const row of rows) {
    const eff = effectiveStatus(row, now);
    if (eff === "available") available += row.amount;
    else if (eff === "pending") pending += row.amount;
  }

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
    capacityTokens: cap.capacityTokens,
    convertedTokens: cap.convertedTokens,
    remainingTokens: cap.remainingTokens,
  };
  const { data: tokenData } = await svc
    .from("tokens_ledger")
    .select("kind, amount, status, available_at, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(50);
  const tokenHistory = ((tokenData ?? []) as TokenRow[]).map((row) => ({
    kind: row.kind,
    amount: row.amount,
    status: row.status,
    availableAt: row.available_at,
    createdAt: row.created_at,
  }));

  const dbHost = (() => { try { return new URL(supabaseConfig().url).host; } catch { return "bad"; } })();
  return NextResponse.json({
    buildTag: "unify-1",
    dbHost,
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
