import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";
import { approvalCapacity, pointsSummary, tokensSummary } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// GET /api/admin/users/[id] — per-user admin view. Admin-only.
// Token figures come from approvalCapacity (imported, not recomputed):
// settled revenue approves tokens at FACE value, and points credited in
// total equal 45% of the user's settled revenue in value.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid user id" }, { status: 400 });

  const { data: profile } = await svc
    .from("profiles")
    .select("id, email, display_name, country, flagged, flag_reason, created_at")
    .eq("id", id)
    .maybeSingle();
  if (!profile) return NextResponse.json({ error: "User not found" }, { status: 404 });

  // is_test (migration-020) is read separately so this view keeps working
  // before the migration runs — it simply reports false until then.
  const { data: testRow } = await svc
    .from("profiles")
    .select("is_test")
    .eq("id", id)
    .maybeSingle();
  const isTest = (testRow as { is_test?: boolean } | null)?.is_test === true;

  const [points, tokens, capacity, devicesRes, tokenRows, ledgerRes, payoutsRes] = await Promise.all([
    pointsSummary(svc, id),
    tokensSummary(svc, id),
    approvalCapacity(svc, id),
    svc.from("devices").select("fingerprint_hash, user_agent, first_seen_at, last_seen_at").eq("user_id", id).order("last_seen_at", { ascending: false }),
    svc.from("tokens_ledger").select("amount, status").eq("user_id", id),
    svc.from("points_ledger").select("id, kind, amount, status, available_at, source_ref, created_at").eq("user_id", id).order("created_at", { ascending: false }).limit(20),
    svc.from("payout_requests").select("id, method, amount_points, amount_value, status, created_at, processed_at").eq("user_id", id).order("created_at", { ascending: false }).limit(20),
  ]);

  // Gross tokens earned = every token row ever credited (pending +
  // converted + rejected), not just the live buckets.
  const tokensEarned = (tokenRows.data ?? []).reduce((s, r) => s + Number(r.amount || 0), 0);
  const tokensRejected = (tokenRows.data ?? [])
    .filter((r) => r.status === "rejected")
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  return NextResponse.json({
    user: {
      id: profile.id,
      email: profile.email,
      displayName: profile.display_name,
      country: profile.country,
      flagged: profile.flagged,
      flagReason: profile.flag_reason,
      isTest,
      createdAt: profile.created_at,
    },
    points,
    tokens: { pending: tokens.pending, converted: tokens.converted, earned: tokensEarned, rejected: tokensRejected },
    revenue: {
      settledUsd: capacity.settledUsd,
      approvableTokens: capacity.approvableTokens,
      creditablePoints: capacity.creditablePoints,
      creditedPoints: capacity.creditedPoints,
      remainingCreditPoints: capacity.remainingCreditPoints,
    },
    devices: (devicesRes.data ?? []).map((d) => ({
      fingerprint: d.fingerprint_hash,
      userAgent: d.user_agent,
      firstSeenAt: d.first_seen_at,
      lastSeenAt: d.last_seen_at,
    })),
    recentLedger: (ledgerRes.data ?? []).map((r) => ({
      id: r.id, kind: r.kind, amount: r.amount, status: r.status,
      availableAt: r.available_at, sourceRef: r.source_ref, createdAt: r.created_at,
    })),
    payoutHistory: (payoutsRes.data ?? []).map((r) => ({
      id: r.id, method: r.method, amountPoints: r.amount_points,
      amountValue: Number(r.amount_value), status: r.status,
      createdAt: r.created_at, processedAt: r.processed_at,
    })),
  });
}
