import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";
import { fulfilDataPayout } from "@/lib/ridamsub";

export const dynamic = "force-dynamic";

// POST /api/admin/payouts/[id]/decision { decision: "approve" | "reject" }
// (the brief's {approve|reject} body is accepted in both shapes:
//  {decision:"approve"} or {approve:true}.)
// Admin-only. Approve -> status 'completed'. Reject -> status 'rejected'
// AND a refund: when the request was made, the user's points were debited
// with a negative 'consumed' points_ledger row (source_ref = request id),
// so rejection inserts a compensating +amount 'available' adjustment row.
// Ledger rows are NEVER deleted or silently edited — the refund is a new
// entry, which is the audit trail. Its source_ref is "refund:<request id>"
// because points_ledger.source_ref is unique per row (the debit already
// carries the bare request id); the prefix keeps the link to the request
// explicit and greppable. Only 'pending' requests can be decided, so a
// payout can never be refunded twice.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const id = params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid payout id" }, { status: 400 });

  let body: { decision?: unknown; approve?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const decision = body.decision === "approve" || body.decision === "reject"
    ? body.decision
    : body.approve === true ? "approve" : null;
  if (!decision) return NextResponse.json({ error: 'Body must be {decision:"approve"|"reject"}' }, { status: 400 });

  const { data: payout } = await svc
    .from("payout_requests")
    .select("id, user_id, amount_points, status, method, destination")
    .eq("id", id)
    .maybeSingle();
  if (!payout) return NextResponse.json({ error: "Payout not found" }, { status: 404 });
  if (payout.status !== "pending") {
    return NextResponse.json({ error: `Payout already ${payout.status}` }, { status: 409 });
  }

  const nowIso = new Date().toISOString();
  if (decision === "approve") {
    // DATA payouts: when the RidamSub integration applies, approving IS
    // sending — the vend happens here, server-side, before completion.
    // A failed vend leaves the payout pending (the error is returned so
    // the admin sees why); it is never marked completed unsent.
    let vend: { status: "vended"; ref: string; transactionId: number | null } | { status: "manual" } = { status: "manual" };
    if (payout.method === "data") {
      const outcome = await fulfilDataPayout(svc, { id: payout.id, destination: (payout.destination ?? null) as Record<string, unknown> | null });
      if (outcome.kind === "failed") {
        return NextResponse.json(
          { error: `Data not sent: ${outcome.error} — the payout is still pending. Fund the provider wallet or fix the problem, then approve again; or reject to refund the points.` },
          { status: 502 },
        );
      }
      if (outcome.kind === "vended") vend = { status: "vended", ref: outcome.ref, transactionId: outcome.transactionId };
    }
    const { error } = await svc
      .from("payout_requests")
      .update({ status: "completed", processed_at: nowIso })
      .eq("id", id)
      .eq("status", "pending");
    if (error) return NextResponse.json({ error: "Could not approve payout" }, { status: 500 });
    return NextResponse.json({ ok: true, status: "completed", vend });
  }

  // Reject: flip the status first (guarded on still-pending), then refund.
  // If the refund insert fails, the status is rolled back to 'pending' so
  // the request returns to the queue rather than stranding the user's points.
  const { error: upErr } = await svc
    .from("payout_requests")
    .update({ status: "rejected", processed_at: nowIso })
    .eq("id", id)
    .eq("status", "pending");
  if (upErr) return NextResponse.json({ error: "Could not reject payout" }, { status: 500 });

  const { error: refundErr } = await svc.from("points_ledger").insert({
    user_id: payout.user_id,
    kind: "adjustment",
    amount: payout.amount_points,
    status: "available",
    available_at: nowIso,
    source_ref: `refund:${id}`,
  });
  if (refundErr) {
    await svc.from("payout_requests").update({ status: "pending", processed_at: null }).eq("id", id);
    return NextResponse.json({ error: "Refund failed — payout returned to the queue" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, status: "rejected", refundedPoints: payout.amount_points });
}
