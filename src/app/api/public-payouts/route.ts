import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { testUserIds } from "@/lib/test-accounts";

export const dynamic = "force-dynamic";

// Public payouts wall feed — the latest COMPLETED payout_requests,
// anonymised for public display on the homepage. No auth (public by design).
//
// HARD PRIVACY RULE: the ONLY things that ever leave this route are a coarse
// value label ("1 GB · MTN" / "5 USDT" / "₦5,000"), the FIRST INITIAL of the
// display name plus the profile country ("T. · Nigeria"), and a timestamp.
// Phone numbers, emails, full names, user ids and wallet addresses are never
// selected into the response — destinations stay server-side.
const CACHE_OK = "public, max-age=0, s-maxage=60, stale-while-revalidate=120";
const CACHE_NONE = "no-store";

type PayoutRow = {
  user_id: string;
  method: string;
  amount_value: number | string;
  destination: Record<string, unknown> | null;
  created_at: string;
  processed_at: string | null;
};

function labelFor(row: PayoutRow): string {
  const dest = row.destination ?? {};
  if (row.method === "data") {
    const network = typeof dest.network === "string" ? dest.network : "";
    const gb = Number(dest.gb);
    // Sub-GB bundles (e.g. the temporary Glo 200 MB test bundle) read in MB.
    const size = gb >= 1 ? `${gb} GB` : `${Math.round(gb * 1000)} MB`;
    if (gb) return network ? `${size} · ${network}` : `${size} data`;
    // Legacy rows priced in MB.
    const mb = Number(row.amount_value);
    if (mb) {
      const g = Math.round((mb / 1024) * 10) / 10;
      return network ? `${g} GB · ${network}` : `${g} GB data`;
    }
    return "Data";
  }
  if (row.method === "usdt") {
    const v = Number(row.amount_value);
    const text = Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
    return `${text} USDT`;
  }
  if (row.method === "naira") {
    return `₦${Math.round(Number(row.amount_value)).toLocaleString("en-US")}`;
  }
  return "Payout";
}

export async function GET() {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ payouts: [] }, { headers: { "Cache-Control": CACHE_NONE } });

  // Over-fetch, then drop internal/test accounts (migration-020) at read
  // time and keep the latest 10 real ones — test payouts never reach the
  // public wall, and real ones are not crowded out by them.
  const { data, error } = await svc
    .from("payout_requests")
    .select("user_id, method, amount_value, destination, created_at, processed_at")
    .eq("status", "completed")
    .order("created_at", { ascending: false })
    .limit(40);
  if (error) {
    console.error("public-payouts query failed", error);
    return NextResponse.json({ payouts: [] }, { headers: { "Cache-Control": CACHE_NONE } });
  }

  const testIds = await testUserIds(svc);
  const rows = ((data ?? []) as PayoutRow[])
    .filter((r) => !testIds.has(r.user_id))
    .slice(0, 10);
  if (rows.length === 0) {
    return NextResponse.json({ payouts: [] }, { headers: { "Cache-Control": CACHE_OK } });
  }

  // Display name + country only — the profile lookup never leaves the server
  // beyond the initial and country composed below.
  const ids = [...new Set(rows.map((r) => r.user_id))];
  const { data: profiles } = await svc
    .from("profiles")
    .select("id, display_name, country")
    .in("id", ids);
  const byId = new Map(
    (profiles ?? []).map((p) => [p.id as string, p as { display_name?: string; country?: string }])
  );

  const payouts = rows.map((row) => {
    const profile = byId.get(row.user_id);
    const name = (profile?.display_name ?? "").trim();
    const initial = name ? name.charAt(0).toUpperCase() : "B";
    const country = (profile?.country ?? "").trim();
    return {
      label: labelFor(row),
      who: country ? `${initial}. · ${country}` : `${initial}.`,
      at: row.processed_at ?? row.created_at,
    };
  });

  return NextResponse.json({ payouts }, { headers: { "Cache-Control": CACHE_OK } });
}
