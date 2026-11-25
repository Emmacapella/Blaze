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
  const uid = "db37d62b-5c98-4cd4-a85e-604db222c373";
  const { data: pts } = await svc.from("points_ledger").select("amount, status").eq("user_id", uid);
  const { data: toks } = await svc.from("tokens_ledger").select("amount, status").eq("user_id", uid);
  return NextResponse.json({
    host,
    conversionRows: convRows ?? [],
    pointsRows: pts ?? [],
    tokenRows: toks ?? [],
  });
}
