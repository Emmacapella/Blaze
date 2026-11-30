import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { DEFAULT_ADS_CONFIG, normalizeAdsConfig } from "@/lib/ads";

export const dynamic = "force-dynamic";

// Public, non-sensitive display config for static pages (e.g. the Part 1
// homepage) so rates shown publicly always match the database instead of
// being hardcoded. ONLY public display values are returned — never the
// internal revenue share or anything user-specific. No auth required.
const FALLBACK = {
  // Ads (Part 8): disabled with no unit keys until Emmanuel configures the
  // admin_settings "ads" key — the fallback can never turn ads on.
  ads: DEFAULT_ADS_CONFIG,
  conversion: { points: 1000, usdt: 0.5, mb: 1854 },
  minimums: { convertPoints: 500, payoutUsdtPoints: 10000, payoutNairaPoints: 7463, payoutDataPoints: 552 },
  // Tiered data bundles (Emmanuel, 26 Nov 2026): a 1 GB tier on every
  // network at the base rate, plus bulk tiers priced from the cheapest
  // real plans (MTN 5 GB = ₦1,500 plan; Airtel 3 GB = ₦800 Awoof plan).
  // Points are priced from each plan's naira cost at ₦0.67/pt so a
  // redemption never costs Blaze more than the points are worth.
  dataBundles: [
    { network: "MTN", gb: 1, points: 552, validity: "30 days" },
    { network: "MTN", gb: 5, points: 2239, validity: "30 days" },
    { network: "Airtel", gb: 1, points: 552, validity: "3 days" },
    { network: "Airtel", gb: 3, points: 1194, validity: "7 days" },
    { network: "Glo", gb: 1, points: 552, validity: "30 days" },
    { network: "9mobile", gb: 1, points: 552, validity: "30 days" },
  ],
};

// Healthy responses may be cached briefly at the edge: this is read by every
// homepage/FAQ/about/payouts visit, and a rate change in admin showing up
// ~30s later is fine (server routes re-read the real values themselves for
// anything that moves points or money). Fallback responses are NEVER cached,
// so an outage can't get "stuck" on the fallback numbers.
const CACHE_OK = "public, max-age=0, s-maxage=30, stale-while-revalidate=120";
const CACHE_NONE = "no-store";

export async function GET() {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json(FALLBACK, { headers: { "Cache-Control": CACHE_NONE, "X-Config-Source": "fallback" } });
  const { data, error } = await svc.from("admin_settings").select("key, value").in("key", [
    "conversion", "min_convert_points", "min_payout_usdt_points", "min_payout_naira_points", "min_payout_data_points", "data_bundles", "ads",
  ]);
  if (error) {
    // Don't pass fallback numbers off as live ones silently.
    console.error("[public-config] admin_settings read failed:", error.code ?? error.message);
    return NextResponse.json(FALLBACK, { headers: { "Cache-Control": CACHE_NONE, "X-Config-Source": "fallback" } });
  }
  const map = new Map((data ?? []).map((r) => [r.key, r.value]));
  const conv = map.get("conversion") as { points?: unknown; usdt?: unknown; mb?: unknown } | undefined;
  const num = (v: unknown, fallback: number) => (typeof v === "number" && v > 0 ? v : fallback);
  const bundlesRaw = map.get("data_bundles");
  const dataBundles = Array.isArray(bundlesRaw)
    ? bundlesRaw.filter(
        (b) => b && typeof b.network === "string" && Number.isFinite(b.gb) && b.gb > 0 && Number.isFinite(b.points) && b.points > 0,
      )
    : FALLBACK.dataBundles;
  return NextResponse.json({
    // Ad unit keys are public by nature (they appear in page source), so the
    // validated ads config is safe to serve here; `enabled` defaults false.
    ads: normalizeAdsConfig(map.get("ads")),
    dataBundles: dataBundles.length > 0 ? dataBundles : FALLBACK.dataBundles,
    conversion: conv && typeof conv.points === "number" && typeof conv.usdt === "number" && typeof conv.mb === "number"
      ? { points: conv.points, usdt: conv.usdt, mb: conv.mb }
      : FALLBACK.conversion,
    minimums: {
      convertPoints: num(map.get("min_convert_points"), FALLBACK.minimums.convertPoints),
      payoutUsdtPoints: num(map.get("min_payout_usdt_points"), FALLBACK.minimums.payoutUsdtPoints),
      payoutNairaPoints: num(map.get("min_payout_naira_points"), FALLBACK.minimums.payoutNairaPoints),
      payoutDataPoints: num(map.get("min_payout_data_points"), FALLBACK.minimums.payoutDataPoints),
    },
  }, { headers: { "Cache-Control": CACHE_OK, "X-Config-Source": "live" } });
}
