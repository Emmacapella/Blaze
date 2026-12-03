import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// GET /api/wager/crash-analysis — PUBLIC (like crash-rounds): distribution
// of the last 2,000 finished rounds for the Analysis tab (Batch B item 7).
// Everything is computed here on the server from crash_rounds; the client
// only renders. Ranges: [1,2), [2,10), [10,∞) — count, percentage of the
// sample, and the longest consecutive streak (max combo) in that range,
// streaks measured in chronological (round-number) order.
const RANGES = [
  { label: "1–2×", test: (cents: number) => cents < 200 },
  { label: "2–10×", test: (cents: number) => cents >= 200 && cents < 1000 },
  { label: "10×+", test: (cents: number) => cents >= 1000 },
] as const;

export async function GET() {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const now = new Date(Date.now()).toISOString();
  const { data } = await svc.from("crash_rounds")
    .select("round_number, crash_cents")
    .lte("crashed_at", now)
    .order("round_number", { ascending: false }).limit(2000);

  const rows = ((data ?? []) as Array<{ round_number: number; crash_cents: number }>);
  const total = rows.length;
  const chronological = [...rows].reverse(); // oldest → newest for streaks

  const ranges = RANGES.map((r) => {
    let count = 0;
    let run = 0;
    let maxStreak = 0;
    for (const row of chronological) {
      if (r.test(row.crash_cents)) {
        count += 1;
        run += 1;
        if (run > maxStreak) maxStreak = run;
      } else {
        run = 0;
      }
    }
    return {
      label: r.label,
      count,
      pct: total ? Math.round((count / total) * 10000) / 100 : 0,
      maxStreak,
    };
  });

  // M4 (Security & Correctness Review, 3 Dec 2026): the analysis changes
  // only as rounds finish, so let the shared CDN cache absorb the load —
  // the 2,000-row read + streak computation runs at most once a minute
  // instead of on every anonymous request.
  return NextResponse.json({
    total,
    ranges,
    latest: rows.slice(0, 60).map((r) => ({ number: r.round_number, crashPoint: r.crash_cents / 100 })),
    serverNow: Date.now(),
  }, {
    headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" },
  });
}
