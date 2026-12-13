import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";
import { pointsSummary } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// POST /api/admin/users/[id]/invalidate { scope: "points"|"tokens"|"all", reason: string }
//
// ANTI-FARM RULE (Emmanuel, 26 Nov 2026): users caught farming (rapid
// page-refreshing to inflate ad impressions, circuit-breaker / device
// fingerprint abuse) get their points INVALIDATED. This action reverses
// the user's current balances with a full audit trail:
//   - Points: compensating NEGATIVE 'adjustment' rows are inserted into
//     points_ledger (one for the Available bucket, one for Pending), with
//     the admin's reason recorded in source_ref. Existing rows are never
//     deleted or edited — the reversal is a new ledger entry, exactly like
//     a payout refund.
//   - Tokens: pending token rows are flipped to status 'rejected' (the
//     token ledger's own reversal state — visible, never deleted).
//   - The account is flagged with the reason, which blocks score
//     submission until an admin unflags it.
// Only CURRENT balances are reversed; points already paid out are outside
// this action's reach (they are handled by the payout process itself).
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid user id" }, { status: 400 });

  let body: { scope?: unknown; reason?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const scope = body.scope === "points" || body.scope === "tokens" || body.scope === "all" ? body.scope : null;
  if (!scope) return NextResponse.json({ error: 'Body scope must be "points", "tokens" or "all"' }, { status: 400 });
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
  if (reason.length < 3) return NextResponse.json({ error: "A reason (min 3 chars) is required — it goes in the audit trail" }, { status: 400 });

  const { data: profile } = await svc.from("profiles").select("id").eq("id", id).maybeSingle();
  if (!profile) return NextResponse.json({ error: "User not found" }, { status: 404 });

  const stamp = Date.now();
  const nowIso = new Date().toISOString();
  let pointsReversed = 0;
  let tokensRejectedCount = 0;
  let tokensRejectedAmount = 0;

  if (scope === "points" || scope === "all") {
    const summary = await pointsSummary(svc, id);
    const buckets: { amount: number; status: "available" | "pending"; tag: string }[] = [];
    if (summary.available > 0) buckets.push({ amount: summary.available, status: "available", tag: "available" });
    if (summary.pending > 0) buckets.push({ amount: summary.pending, status: "pending", tag: "pending" });
    for (const b of buckets) {
      const { error } = await svc.from("points_ledger").insert({
        user_id: id,
        kind: "adjustment",
        amount: -b.amount,
        status: b.status,
        available_at: nowIso,
        source_ref: `invalidate:${reason}:${stamp}:${b.tag}`,
      });
      if (error) return NextResponse.json({ error: "Could not reverse points" }, { status: 500 });
      pointsReversed += b.amount;
    }
  }

  if (scope === "tokens" || scope === "all") {
    const { data: pendingTokens } = await svc
      .from("tokens_ledger")
      .select("id, amount")
      .eq("user_id", id)
      .eq("status", "pending");
    tokensRejectedCount = (pendingTokens ?? []).length;
    tokensRejectedAmount = (pendingTokens ?? []).reduce((s, r) => s + Number(r.amount || 0), 0);
    if (tokensRejectedCount > 0) {
      const { error } = await svc
        .from("tokens_ledger")
        .update({ status: "rejected" })
        .eq("user_id", id)
        .eq("status", "pending");
      if (error) return NextResponse.json({ error: "Could not reject tokens" }, { status: 500 });
    }
  }

  await svc
    .from("profiles")
    .update({ flagged: true, flag_reason: `Invalidated (${scope}): ${reason}`.slice(0, 300) })
    .eq("id", id);

  return NextResponse.json({
    ok: true,
    scope,
    pointsReversed,
    tokensRejectedCount,
    tokensRejectedAmount,
    flagged: true,
  });
}
