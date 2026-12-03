import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

// GET /api/admin/payouts — the payout approval queue (pending requests,
// oldest first so the queue is worked in order). Admin-only.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { data, error } = await svc
    .from("payout_requests")
    .select("id, user_id, method, amount_points, amount_value, destination, status, reference, created_at")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load payouts" }, { status: 500 });

  const ids = [...new Set((data ?? []).map((r) => r.user_id))];
  const { data: profiles } = ids.length
    ? await svc.from("profiles").select("id, email, display_name, country, flagged").in("id", ids)
    : { data: [] as { id: string; email: string; display_name: string | null; country: string | null; flagged: boolean }[] };
  const byId = new Map((profiles ?? []).map((p) => [p.id, p]));

  return NextResponse.json({
    payouts: (data ?? []).map((r) => ({
      id: r.id,
      userId: r.user_id,
      // Tournament-winner prizes flow through this same queue (no new
      // rails): Part 7 marks them via the request reference ("tournament…")
      // or a tournament flag/week inside the destination jsonb.
      tournament:
        (typeof r.reference === "string" && /^tournament/i.test(r.reference)) ||
        (r.destination != null && typeof r.destination === "object" &&
          ((r.destination as Record<string, unknown>).tournament === true ||
            typeof (r.destination as Record<string, unknown>).tournament_week === "string")),
      user: byId.get(r.user_id)
        ? { email: byId.get(r.user_id)!.email, displayName: byId.get(r.user_id)!.display_name, country: byId.get(r.user_id)!.country, flagged: byId.get(r.user_id)!.flagged }
        : null,
      method: r.method,
      amountPoints: r.amount_points,
      amountValue: Number(r.amount_value),
      destination: r.destination,
      status: r.status,
      reference: r.reference,
      createdAt: r.created_at,
    })),
  });
}
