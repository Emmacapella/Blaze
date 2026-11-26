import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Payout history — the caller's OWN payout_requests, newest first.
// Identity comes ONLY from the verified Bearer token; no client-supplied
// user id is accepted or trusted.
export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data, error } = await svc
    .from("payout_requests")
    .select("id, method, amount_points, amount_value, destination, status, reference, created_at, processed_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: "Could not load payout history" }, { status: 500 });

  const payouts = (data ?? []).map((r) => ({
    id: r.id,
    method: r.method,
    amountPoints: r.amount_points,
    amountValue: Number(r.amount_value),
    destination: r.destination,
    status: r.status,
    reference: r.reference,
    createdAt: r.created_at,
    processedAt: r.processed_at,
  }));
  return NextResponse.json({ payouts });
}
