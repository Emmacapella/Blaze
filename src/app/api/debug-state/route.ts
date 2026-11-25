import { NextResponse } from "next/server";
import { createServiceSupabase, supabaseConfig } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// TEMPORARY diagnostic (supervisor, 25 Nov 2026): reports which database
// this deployment actually reads. Delete after the split-brain is fixed.
export async function GET() {
  const cfg = supabaseConfig();
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "no svc" }, { status: 503 });
  const host = (() => { try { return new URL(cfg.url).host; } catch { return "bad-url"; } })();
  const { data: convRows } = await svc.from("admin_settings").select("key, value").eq("key", "conversion");
  const { data: allPoints } = await svc.from("points_ledger").select("user_id, amount, status").order("created_at", { ascending: false }).limit(25);
  const { data: allTokens } = await svc.from("tokens_ledger").select("user_id, amount, status").order("created_at", { ascending: false }).limit(25);
  const { count: profileCount } = await svc.from("profiles").select("id", { count: "exact", head: true });
  return NextResponse.json({
    host,
    conversionRows: convRows ?? [],
    profileCount,
    pointsLedgerSample: allPoints ?? [],
    tokensLedgerSample: allTokens ?? [],
  });
}
