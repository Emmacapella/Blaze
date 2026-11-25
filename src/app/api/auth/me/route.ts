import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const userId = new URL(req.url).searchParams.get("userId") ?? "";
  if (!userId) return NextResponse.json({ error: "userId required" }, { status: 400 });
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const { data: profile } = await svc
    .from("profiles")
    .select("id, email, display_name, country, flagged")
    .eq("id", userId)
    .maybeSingle();
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
  const { data: ledger } = await svc
    .from("points_ledger")
    .select("amount, status")
    .eq("user_id", userId);
  let pending = 0, available = 0;
  for (const row of ledger ?? []) {
    if (row.status === "pending") pending += row.amount;
    if (row.status === "available") available += row.amount;
  }
  return NextResponse.json({
    user: { id: profile.id, email: profile.email, displayName: profile.display_name, country: profile.country, flagged: profile.flagged },
    points: { pending, available },
  });
}
