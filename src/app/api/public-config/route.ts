import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// Public, non-sensitive display config for static pages (e.g. the Part 1
// homepage) so rates shown publicly always match the database instead of
// being hardcoded. ONLY public display values are returned — never the
// internal revenue share or anything user-specific. No auth required.
const FALLBACK = {
  conversion: { points: 1000, usdt: 0.5, mb: 3072 },
  minimums: { convertPoints: 500, payoutUsdtPoints: 1000, payoutNairaPoints: 2000, payoutDataPoints: 500 },
};

export async function GET() {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json(FALLBACK);
  const { data } = await svc.from("admin_settings").select("key, value").in("key", [
    "conversion", "min_convert_points", "min_payout_usdt_points", "min_payout_naira_points", "min_payout_data_points",
  ]);
  const map = new Map((data ?? []).map((r) => [r.key, r.value]));
  const conv = map.get("conversion") as { points?: unknown; usdt?: unknown; mb?: unknown } | undefined;
  const num = (v: unknown, fallback: number) => (typeof v === "number" && v > 0 ? v : fallback);
  return NextResponse.json({
    conversion: conv && typeof conv.points === "number" && typeof conv.usdt === "number" && typeof conv.mb === "number"
      ? { points: conv.points, usdt: conv.usdt, mb: conv.mb }
      : FALLBACK.conversion,
    minimums: {
      convertPoints: num(map.get("min_convert_points"), FALLBACK.minimums.convertPoints),
      payoutUsdtPoints: num(map.get("min_payout_usdt_points"), FALLBACK.minimums.payoutUsdtPoints),
      payoutNairaPoints: num(map.get("min_payout_naira_points"), FALLBACK.minimums.payoutNairaPoints),
      payoutDataPoints: num(map.get("min_payout_data_points"), FALLBACK.minimums.payoutDataPoints),
    },
  });
}
