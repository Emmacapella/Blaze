import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";
import { fulfilDataPayout } from "@/lib/ridamsub";

export const dynamic = "force-dynamic";

// POST /api/admin/payouts/[id]/decision { decision: "approve" | "reject" }
// (the brief's {approve|reject} body is accepted in both shapes:
//  {decision:"approve"} or {approve:true}.)
// Admin-only.
//
// ATOMIC CLAIM PROTOCOL (Security Review H4, 3 Dec): a decision first
// CLAIMS the payout with a single conditional update —
//   UPDATE payout_requests SET status='processing'
//   WHERE id=$id AND status='pending' RETURNING the row.
// Postgres serialises the competing updates, so exactly ONE of any number
// of parallel decisions wins the claim; every other one matches zero rows
// and gets 409. Only the claim holder may vend, refund or finalise, and
// every later transition is itself conditional on status='processing'
// with its returned row checked — a decision can therefore never vend
// twice, never vend AND refund, and never report success for a transition
// that did not happen.
//
// Approve -> vend first (data payouts), then 'completed'.
// Reject  -> refund, then 'rejected'. When the request was made, the
// user's points were debited with a negative 'consumed' points_ledger row
// (source_ref = request id), so rejection inserts a compensating
// +amount 'available' adjustment row. Ledger rows are NEVER deleted or
// silently edited — the refund is a new entry, which is the audit trail.
// Its source_ref is "refund:<request id>" because points_ledger.source_ref
// is unique per row (the debit already carries the bare request id); the
// unique reference is a second, ledger-level guard against double refunds.
//
// Any failure after the claim RELEASES it (status back to 'pending'), so
// the payout returns to the queue instead of stranding in 'processing'.
// Tournament prizes (reference "tournament:…") get one extra gate (R3):
// approval is refused while the winner's profile is flagged — see below.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid payout id" }, { status: 400 });

  let body: { decision?: unknown; approve?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const decision = body.decision === "approve" || body.decision === "reject"
    ? body.decision
    : body.approve === true ? "approve" : null;
  if (!decision) return NextResponse.json({ error: 'Body must be {decision:"approve"|"reject"}' }, { status: 400 });

  // ---- Claim atomically. This replaces the old read-then-check: the
  // conditional update IS the check, and its returned row is the payout.
  const { data: payout, error: claimErr } = await svc
    .from("payout_requests")
    .update({ status: "processing" })
    .eq("id", id)
    .eq("status", "pending")
    .select("id, user_id, amount_points, status, method, destination, reference")
    .maybeSingle();
  if (claimErr) return NextResponse.json({ error: "Could not claim payout" }, { status: 500 });
  if (!payout) {
    const { data: existing } = await svc
      .from("payout_requests")
      .select("status")
      .eq("id", id)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: "Payout not found" }, { status: 404 });
    if (existing.status === "processing") {
      return NextResponse.json({ error: "Already being processed" }, { status: 409 });
    }
    return NextResponse.json({ error: `Payout already ${existing.status}` }, { status: 409 });
  }

  // Release the claim after a failure so the payout returns to the queue.
  const release = async () => {
    await svc
      .from("payout_requests")
      .update({ status: "pending", processed_at: null })
      .eq("id", id)
      .eq("status", "processing");
  };

  // TOURNAMENT PRIZE GUARD (R3, 6 Dec recheck): a prize was earned while
  // the winner was in good standing, but the account may have been
  // flagged SINCE — re-check at decision time. Approving a tournament
  // payout (reference "tournament:…") for a currently-flagged winner is
  // refused: the claim is released, the request stays pending, and the
  // admin is told why. Rejecting stays allowed (it sends nothing), and
  // ordinary user payouts are untouched by this check.
  if (decision === "approve" && typeof payout.reference === "string" && /^tournament/i.test(payout.reference)) {
    const { data: winner } = await svc
      .from("profiles")
      .select("flagged")
      .eq("id", payout.user_id)
      .maybeSingle();
    if (winner?.flagged) {
      await release();
      return NextResponse.json(
        { error: "Winner is flagged — tournament prize approval refused. The request stays pending: unflag the account if the flag was a mistake, or reject the payout instead." },
        { status: 422 },
      );
    }
  }

  const nowIso = new Date().toISOString();
  if (decision === "approve") {
    // DATA payouts: when the RidamSub integration applies, approving IS
    // sending — the vend happens here, server-side, while holding the
    // claim, before completion. A failed vend releases the claim (the
    // payout is pending again; the error is returned so the admin sees
    // why); it is never marked completed unsent.
    let vend: { status: "vended"; ref: string; transactionId: number | null } | { status: "manual" } = { status: "manual" };
    if (payout.method === "data") {
      const outcome = await fulfilDataPayout(svc, { id: payout.id, destination: (payout.destination ?? null) as Record<string, unknown> | null });
      if (outcome.kind === "failed") {
        await release();
        return NextResponse.json(
          { error: `Data not sent: ${outcome.error} — the payout is still pending. Fund the provider wallet or fix the problem, then approve again; or reject to refund the points.` },
          { status: 502 },
        );
      }
      if (outcome.kind === "vended") vend = { status: "vended", ref: outcome.ref, transactionId: outcome.transactionId };
    }
    const { data: done, error } = await svc
      .from("payout_requests")
      .update({ status: "completed", processed_at: nowIso })
      .eq("id", id)
      .eq("status", "processing")
      .select("id")
      .maybeSingle();
    if (error || !done) {
      return NextResponse.json(
        { error: vend.status === "vended" ? "Data was sent but the payout state changed during approval — check the payout before doing anything else." : "Could not approve payout" },
        { status: 500 },
      );
    }
    return NextResponse.json({ ok: true, status: "completed", vend });
  }

  // Reject: refund first (the unique "refund:<id>" source_ref makes a
  // double refund impossible at the ledger level), then flip to
  // 'rejected' — both while holding the claim, so no parallel approve
  // can vend against a refunded payout. A refund failure releases the
  // claim and the payout returns to the queue with points still debited.
  const { error: refundErr } = await svc.from("points_ledger").insert({
    user_id: payout.user_id,
    kind: "adjustment",
    amount: payout.amount_points,
    status: "available",
    available_at: nowIso,
    source_ref: `refund:${id}`,
  });
  if (refundErr) {
    await release();
    return NextResponse.json({ error: "Refund failed — payout returned to the queue" }, { status: 500 });
  }
  const { data: done, error: upErr } = await svc
    .from("payout_requests")
    .update({ status: "rejected", processed_at: nowIso })
    .eq("id", id)
    .eq("status", "processing")
    .select("id")
    .maybeSingle();
  if (upErr || !done) {
    return NextResponse.json({ error: "Refund was recorded but the payout state changed during rejection — check the payout before doing anything else." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, status: "rejected", refundedPoints: payout.amount_points });
}
