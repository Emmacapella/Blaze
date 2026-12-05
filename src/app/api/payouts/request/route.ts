import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { pointsSummary, settleTokens, userFromToken } from "@/lib/accounts";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

// Payouts — request a conversion/withdrawal of AVAILABLE points.
//
// SECURITY PRINCIPLE: nothing from the frontend is trusted. Identity comes
// ONLY from the verified Bearer token; rates, minimums and the available
// balance are all recomputed here from admin_settings + points_ledger.
// Any rates/values a client sends are ignored.
//
// On success TWO rows are written, as a pair (contract with /api/wallet):
//   1. payout_requests { user_id, method, amount_points, amount_value,
//      destination, status: "pending" }
//   2. points_ledger debit { kind: convert_usdt | convert_data |
//      payout_naira, amount: -points, status: "consumed",
//      source_ref: <the payout_requests row id> }
// The wallet History feed renders the payout_requests row and skips the
// matching debit, so the user sees exactly one clean entry. The pair is
// written by ONE database function, request_payout() (migration-021),
// which re-checks the balance and inserts both rows in a single
// transaction under the per-user advisory lock — never one without the
// other, and never more than the balance allows.
//
// Processing is a MANUAL queue for v1 (Part 10 admin works the queue).
// Provider plug-in points for later — NO live provider calls are made and
// no provider API keys exist yet:
//   naira -> Paystack / Flutterwave transfers
//   usdt  -> a crypto payout processor / business wallet
//   data  -> VTpass / Reloadly
const PROVIDERS: Record<string, string> = {
  usdt: "manual queue (crypto processor plugs in here)",
  naira: "manual queue (Paystack/Flutterwave plug in here)",
  data: "manual queue (VTpass/Reloadly plug in here)",
};

const FALLBACK_CONVERSION = { points: 1000, usdt: 0.5, mb: 1854 };
// Value minimums set by Emmanuel (26 Nov 2026): 5 USDT / ₦5,000 / 1 GB,
// expressed in points at the current rates. The server normally reads the
// points minimums live from admin_settings; these are only the fallback if
// a setting is somehow absent.
const FALLBACK_MINIMUMS = { usdt: 10000, naira: 7463, data: 552 } as const;
// ₦ per USDT — normally the admin_settings key "naira_per_usdt", read at
// request time (admin-adjustable). 1340 is only the fallback if absent.
const FALLBACK_NAIRA_PER_USDT = 1340;

// Tiered data bundles (Emmanuel, 26 Nov 2026): data payouts are
// bundle-based, not free-amount. The live table is the admin_settings key
// "data_bundles" (same shape as GET /api/public-config's dataBundles);
// this is only the fallback if that key is somehow absent.
type DataBundle = { network: string; gb: number; points: number; validity: string };
const FALLBACK_DATA_BUNDLES: DataBundle[] = [
  { network: "MTN", gb: 1, points: 552, validity: "30 days" },
  { network: "MTN", gb: 5, points: 2239, validity: "30 days" },
  { network: "Airtel", gb: 1, points: 552, validity: "3 days" },
  { network: "Airtel", gb: 3, points: 1194, validity: "7 days" },
  { network: "Glo", gb: 1, points: 552, validity: "30 days" },
  // TEMPORARY (3 Dec 2026): Glo 200 MB test bundle (RidamSub plan 219,
  // ₦84) so the first live approve→vend test can run end to end. Priced at
  // the standard rate: 552 pts/GB × 0.2 = ~110 pts. Remove after the test.
  { network: "Glo", gb: 0.2, points: 110, validity: "14 days" },
  { network: "9mobile", gb: 1, points: 552, validity: "30 days" },
];
// Bundle-aware price sanity (replaces the flat 552-pt floor from the
// 1 GB-minimum era, which would have rejected legitimate sub-GB bundles).
// A bundle's points price must sit between 50% and 100% of the base rate
// (552 pts per GB × size): the top of the band stops a bundle being priced
// ABOVE the standard rate, the bottom catches fat-finger or malicious
// mispricing (e.g. 5 GB for 10 pts), and an absolute floor keeps near-free
// vends impossible at any size. Bulk bundles already live inside the band
// (MTN 5 GB at 2,239 = 81% of base; Airtel 3 GB at 1,194 = 72%).
const BASE_POINTS_PER_GB = 552;
const BUNDLE_MIN_POINTS = 25;

type Method = "usdt" | "naira" | "data";
// The method → ledger-kind mapping now lives in request_payout()
// (migration-021): usdt → convert_usdt, data → convert_data,
// naira → payout_naira.

function bearer(req: Request): string {
  const auth = req.headers.get("authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

function cleanStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Validate + normalise the destination for a method. Returns {dest} or {error}. */
function validateDestination(
  method: Method,
  raw: unknown,
): { dest: Record<string, string> } | { error: string } {
  const d = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (method === "usdt") {
    const network = cleanStr(d.network).toUpperCase();
    const address = cleanStr(d.address);
    if (network !== "TRC20" && network !== "BEP20") return { error: "Choose a network: TRC20 or BEP20." };
    if (network === "TRC20") {
      // Tron address: 34 chars, starts with T, base58 charset.
      if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
        return { error: "Enter a valid TRC20 wallet address (34 characters, starting with T)." };
      }
    } else {
      // EVM address: 0x + 40 hex chars.
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
        return { error: "Enter a valid BEP20 wallet address (0x followed by 40 hex characters)." };
      }
    }
    return { dest: { network, address } };
  }
  if (method === "naira") {
    const bankName = cleanStr(d.bankName);
    const accountNumber = cleanStr(d.accountNumber).replace(/\s+/g, "");
    const accountName = cleanStr(d.accountName);
    if (bankName.length < 2) return { error: "Enter your bank name." };
    if (!/^\d{10}$/.test(accountNumber)) return { error: "Enter a valid 10-digit account number." };
    if (accountName.length < 3) return { error: "Enter the account name." };
    return { dest: { bankName, accountNumber, accountName } };
  }
  // data — NIGERIA ONLY. Accept 0XXXXXXXXXX or +234XXXXXXXXXX, normalise
  // to +234…, then enforce the Nigerian mobile pattern.
  const network = cleanStr(d.network);
  const phoneRaw = cleanStr(d.phone).replace(/[\s-]+/g, "");
  if (!["MTN", "Airtel", "Glo", "9mobile"].includes(network)) {
    return { error: "Choose a network: MTN, Airtel, Glo or 9mobile." };
  }
  const phone = phoneRaw.startsWith("0") ? `+234${phoneRaw.slice(1)}` : phoneRaw;
  if (!/^\+234[789][01]\d{8}$/.test(phone)) {
    return { error: "Data payouts are Nigeria only — enter a valid Nigerian mobile number (e.g. 0803 000 0000 or +234 803 000 0000)." };
  }
  return { dest: { network, phone } };
}

export async function POST(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const user = await userFromToken(svc, bearer(req));
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: profile } = await svc
    .from("profiles").select("id, flagged").eq("id", user.id).maybeSingle();
  if (!profile) return NextResponse.json({ error: "We couldn't find your account profile — try signing out and back in." }, { status: 404 });
  if (profile.flagged) {
    return NextResponse.json({ error: "This account is flagged and cannot request payouts." }, { status: 403 });
  }
  // Recheck N6 + N2: this route had no rate limit of its own. A
  // payout request is a money-out action, so the brake is per user
  // (5/hour — far above honest use) and fails CLOSED: if the
  // Postgres limiter errors, requests pause rather than run unbraked.
  const payoutRl = await rateLimit(`payout:request:${user.id}`, 5, 3_600_000, { failClosed: true });
  if (!payoutRl.ok) {
    return NextResponse.json(
      { error: "Too many payout requests — please wait a while and try again.", retryAfterSec: payoutRl.retryAfterSec },
      { status: 429 },
    );
  }
  // Email verification gate (Emmanuel, 3 Dec 2026): unverified
  // accounts can sign in and play, but cannot request payouts.
  // State comes from Supabase (email_confirmed_at on the verified
  // token's auth user) — never from anything the client sends.
  if (!user.email_confirmed_at) {
    return NextResponse.json(
      { error: "Verify your email before requesting a payout — check your inbox for the confirmation link, or resend it from your profile." },
      { status: 403 },
    );
  }

  let body: { method?: unknown; points?: unknown; destination?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const method = body.method as Method;
  if (method !== "usdt" && method !== "naira" && method !== "data") {
    return NextResponse.json({ error: "Choose a payout method: usdt, naira or data." }, { status: 400 });
  }
  // Rates + minimums + naira rate + data bundles — ALL from admin_settings.
  const { data: settings } = await svc.from("admin_settings").select("key, value").in("key", [
    "conversion",
    "min_payout_usdt_points", "min_payout_naira_points", "min_payout_data_points",
    "naira_per_usdt", "usdt_naira_rate", "naira_rate", "exchange_rate_naira",
    "data_bundles",
  ]);
  const map = new Map((settings ?? []).map((r) => [r.key, r.value]));
  const convRaw = map.get("conversion") as { points?: unknown; usdt?: unknown; mb?: unknown; nairaPerUsdt?: unknown; naira_per_usdt?: unknown } | undefined;
  const conversion =
    convRaw && typeof convRaw.points === "number" && convRaw.points > 0 &&
    typeof convRaw.usdt === "number" && typeof convRaw.mb === "number"
      ? { points: convRaw.points, usdt: convRaw.usdt, mb: convRaw.mb }
      : FALLBACK_CONVERSION;
  const numSetting = (key: string, fallback: number) => {
    const v = map.get(key);
    return typeof v === "number" && v > 0 ? v : fallback;
  };
  const minimums: Record<Method, number> = {
    usdt: numSetting("min_payout_usdt_points", FALLBACK_MINIMUMS.usdt),
    naira: numSetting("min_payout_naira_points", FALLBACK_MINIMUMS.naira),
    data: numSetting("min_payout_data_points", FALLBACK_MINIMUMS.data),
  };
  const checked = validateDestination(method, body.destination);
  if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 });

  // Value — recomputed server-side only. Client-sent values are ignored.
  const usdtPerPoint = conversion.usdt / conversion.points;
  let points: number;
  let amountValue: number;
  let unit: "USDT" | "NGN" | "MB";
  let finalDest: Record<string, string | number> = checked.dest;
  if (method === "data") {
    // Bundle-based: the client names {network, gb}; the server finds the
    // exact bundle in admin_settings "data_bundles" and debits ITS points
    // — a client-sent points amount for data is never trusted or used.
    const rawDest = (body.destination && typeof body.destination === "object" ? body.destination : {}) as Record<string, unknown>;
    const gbRaw = (body as Record<string, unknown>).gb ?? rawDest.gb;
    const gb = typeof gbRaw === "number" ? gbRaw : Number(gbRaw);
    const bundlesRaw = map.get("data_bundles");
    const bundles: DataBundle[] = Array.isArray(bundlesRaw)
      ? (bundlesRaw.filter((b) => b && typeof b === "object" &&
          typeof (b as DataBundle).network === "string" &&
          typeof (b as DataBundle).gb === "number" &&
          typeof (b as DataBundle).points === "number") as DataBundle[])
      : [];
    const table = bundles.length > 0 ? bundles : FALLBACK_DATA_BUNDLES;
    const bundle = table.find((b) => b.network === checked.dest.network && b.gb === gb);
    if (!bundle) {
      return NextResponse.json({ error: "Choose one of the available data bundles for your network." }, { status: 400 });
    }
    const baseForSize = bundle.gb * BASE_POINTS_PER_GB;
    if (bundle.points < BUNDLE_MIN_POINTS || bundle.points < baseForSize * 0.5 || bundle.points > baseForSize) {
      return NextResponse.json({ error: "That data bundle is not available." }, { status: 400 });
    }
    points = bundle.points;
    amountValue = bundle.gb * 1024; // MB, for the wallet history feed
    unit = "MB";
    // Record the exact bundle on the request so fulfilment knows which
    // plan to buy (network + GB + validity ride in the destination).
    finalDest = { ...checked.dest, gb: bundle.gb, validity: bundle.validity };
  } else {
    const p = body.points;
    if (typeof p !== "number" || !Number.isInteger(p) || p <= 0) {
      return NextResponse.json({ error: "Points must be a positive whole number." }, { status: 400 });
    }
    points = p;
    if (points < minimums[method]) {
      const friendly = method === "usdt"
        ? `USDT payouts start at ${minimums[method].toLocaleString()} points (5 USDT)`
        : `Naira payouts start at ${minimums[method].toLocaleString()} points (₦5,000)`;
      return NextResponse.json(
        { error: `${friendly} — you entered ${points.toLocaleString()} points.` },
        { status: 400 },
      );
    }
    if (method === "usdt") {
      amountValue = +(points * usdtPerPoint).toFixed(4);
      unit = "USDT";
    } else {
    // Naira: rate read from admin_settings at request time — the
    // "naira_per_usdt" key (admin-adjustable). Fallback 1340 only if the
    // key is somehow absent. Naira value = points × USDT-per-point × rate.
    const candidates = [
      map.get("naira_per_usdt"), map.get("usdt_naira_rate"),
      map.get("naira_rate"), map.get("exchange_rate_naira"),
      convRaw?.nairaPerUsdt, convRaw?.naira_per_usdt,
    ];
      const found = candidates.find((v) => typeof v === "number" && v > 0) as number | undefined;
      const nairaPerUsdt = found ?? FALLBACK_NAIRA_PER_USDT;
      amountValue = +(points * usdtPerPoint * nairaPerUsdt).toFixed(2);
      unit = "NGN";
    }
  }

  // Balance: settle due tokens first (same as /api/wallet), then recompute
  // AVAILABLE points with the date-aware rule in pointsSummary. Pending
  // points can never be converted.
  await settleTokens(svc, user.id);
  const { available } = await pointsSummary(svc, user.id);
  if (points > available) {
    return NextResponse.json(
      { error: `Not enough Available points — you have ${available.toLocaleString()} and this request needs ${points.toLocaleString()}. Pending points and tokens can't be converted.` },
      { status: 400 },
    );
  }

  // Per-user brake (Review N6): at most 5 payout requests per hour per
  // account, counted only once a request has passed every validation
  // above and is about to become a real payout — invalid-input probing
  // doesn't burn the quota, and a burst of real requests can't flood the
  // manual admin queue. Postgres-backed limiter (migration-023) with an
  // in-memory fallback if that path is unavailable.
  const brake = await rateLimit(`payout-request:user:${user.id}`, 5, 60 * 60 * 1000);
  if (!brake.ok) {
    return NextResponse.json(
      { error: "Too many payout requests — please wait a while before requesting another.", retryAfterSeconds: brake.retryAfterSec },
      { status: 429 },
    );
  }

  // Atomic placement (migration-021, Security Review C3): the
  // request_payout() function takes the SAME per-user advisory lock the
  // wager functions use and does balance-check + request insert + ledger
  // debit in ONE transaction. The old insert-then-debit sequence (with a
  // delete-on-failure rollback) let parallel requests each see the full
  // balance and overdraw. The pointsSummary check above stays as the
  // friendly fast path; the function is the authoritative guard.
  // FAIL SAFE: if the migration has not run yet, the rpc errors and NO
  // payout is created — the route never falls back to the racy path.
  const { data: payoutId, error: rpcErr } = await svc.rpc("request_payout", {
    p_user: user.id,
    p_method: method,
    p_points: points,
    p_value: amountValue,
    p_dest: finalDest,
  });
  if (rpcErr) {
    if ((rpcErr.message ?? "").includes("payout_insufficient")) {
      // Lost a race: the balance dropped between the check above and the
      // locked function (a parallel payout or a bet got there first).
      return NextResponse.json(
        { error: `Not enough Available points — this request needs ${points.toLocaleString()} points. Pending points and tokens can't be converted.` },
        { status: 400 },
      );
    }
    console.error("request_payout rpc failed", rpcErr);
    return NextResponse.json(
      { error: "Could not create your payout request. Please try again." },
      { status: 500 },
    );
  }
  const requestRow = { id: payoutId as string, created_at: new Date().toISOString() };

  return NextResponse.json(
    {
      ok: true,
      provider: PROVIDERS[method],
      payout: {
        id: requestRow.id,
        method,
        amountPoints: points,
        amountValue,
        unit,
        destination: finalDest,
        status: "pending",
        createdAt: requestRow.created_at,
      },
    },
    { status: 201 },
  );
}
