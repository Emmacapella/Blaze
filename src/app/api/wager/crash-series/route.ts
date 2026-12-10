import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { listSeriesCommitments } from "@/lib/wager/seed-chain";

export const dynamic = "force-dynamic";

// GET /api/wager/crash-series — PUBLIC seed-chain commitments (Emmanuel's
// ruling, 10 Dec 2026): every Crash seed series' terminus hash and
// checkpoint hashes, published before the series' first round so anyone
// can verify reveals against them (Part 34's /verify consumes this).
// Commitments change only at series rollover, so the shared CDN cache
// absorbs the load. Before migration-030 runs (or before activation)
// this returns an empty list — never an error.
export async function GET() {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const series = await listSeriesCommitments(svc, "crash");
  return NextResponse.json(
    { series },
    { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } },
  );
}
