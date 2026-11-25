import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Wallet — the user's real points, straight from points_ledger.
//
// Identity comes ONLY from the verified Supabase access token in the
// Authorization header. No client-supplied user id is accepted or trusted.
//
// Effective balance rule (read-only, date-aware): a 'pending' row whose
// available_at has passed counts as Available, even though its stored
// status has not been flipped. Nothing is written back here.
//   Available = sum('available' rows) + sum('pending' rows past available_at)
//   Pending   = sum('pending' rows not yet due)
// Other stored statuses ('consumed', 'held') count in neither balance.
//
// Conversion anchor (corrected, admin-adjustable in admin_settings later):
//   1,000 pts = 0.005 USDT = 30.72 MB  →  1 pt = 0.000005 USDT = 0.03072 MB
//   (Final anchor, correction #3: USDT side reduced 100x — points are
//   easy to earn; MB side unchanged.)
const USDT_PER_POINT = 0.000005;
const MB_PER_POINT = 0.03072;

type LedgerRow = {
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

  const { data, error } = await svc
    .from("points_ledger")
    .select("kind, amount, status, available_at, created_at")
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
    createdAt: row.created_at,
  }));

  return NextResponse.json({
    balances: {
      available,
      pending,
      total: available + pending,
      availableUsdt: +(available * USDT_PER_POINT).toFixed(6),
      availableMb: +(available * MB_PER_POINT).toFixed(2),
      pendingUsdt: +(pending * USDT_PER_POINT).toFixed(6),
      pendingMb: +(pending * MB_PER_POINT).toFixed(2),
    },
    conversion: { points: 1000, usdt: 0.005, mb: 30.72 },
    history,
  });
}
