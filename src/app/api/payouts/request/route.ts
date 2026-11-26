import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { pointsSummary, settleTokens, userFromToken } from "@/lib/accounts";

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
// matching debit, so the user sees exactly one clean entry. If the debit
// fails, the request row is deleted and the call errors — never one without
// the other.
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

const FALLBACK_CONVERSION = { points: 1000, usdt: 0.5, mb: 3072 };
// Value minimums set by Emmanuel (26 Nov 2026): 5 USDT / ₦5,000 / 2 GB,
// expressed in points at the current rates. The server normally reads the
// points minimums live from admin_settings; these are only the fallback if
// a setting is somehow absent.
const FALLBACK_MINIMUMS = { usdt: 10000, naira: 7463, data: 667 } as const;
// ₦ per USDT — normally the admin_settings key "naira_per_usdt", read at
// request time (admin-adjustable). 1340 is only the fallback if absent.
const FALLBACK_NAIRA_PER_USDT = 1340;

type Method = "usdt" | "naira" | "data";
const LEDGER_KIND: Record<Method, string> = {
  usdt: "convert_usdt",
  naira: "payout_naira",
  data: "convert_data",
};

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
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
  if (profile.flagged) {
    return NextResponse.json({ error: "This account is flagged and cannot request payouts." }, { status: 403 });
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
  const points = body.points;
  if (typeof points !== "number" || !Number.isInteger(points) || points <= 0) {
    return NextResponse.json({ error: "Points must be a positive whole number." }, { status: 400 });
  }

  const checked = validateDestination(method, body.destination);
  if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 });

  // Rates + minimums + (possible) naira rate — ALL from admin_settings.
  const { data: settings } = await svc.from("admin_settings").select("key, value").in("key", [
    "conversion",
    "min_payout_usdt_points", "min_payout_naira_points", "min_payout_data_points",
    "naira_per_usdt", "usdt_naira_rate", "naira_rate", "exchange_rate_naira",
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
  if (points < minimums[method]) {
    return NextResponse.json(
      { error: `Minimum for ${method} payouts is ${minimums[method].toLocaleString()} points.` },
      { status: 400 },
    );
  }

  // Value — recomputed server-side only. Client-sent values are ignored.
  const usdtPerPoint = conversion.usdt / conversion.points;
  const mbPerPoint = conversion.mb / conversion.points;
  let amountValue: number;
  let unit: "USDT" | "NGN" | "MB";
  if (method === "usdt") {
    amountValue = +(points * usdtPerPoint).toFixed(4);
    unit = "USDT";
  } else if (method === "data") {
    amountValue = +(points * mbPerPoint).toFixed(2);
    unit = "MB";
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

  // Balance: settle due tokens first (same as /api/wallet), then recompute
  // AVAILABLE points with the date-aware rule in pointsSummary. Pending
  // points can never be converted.
  await settleTokens(svc, user.id);
  const { available } = await pointsSummary(svc, user.id);
  if (points > available) {
    return NextResponse.json({ error: "Insufficient available points" }, { status: 400 });
  }

  // Write the pair: payout request first, then the matching ledger debit.
  const { data: requestRow, error: reqErr } = await svc
    .from("payout_requests")
    .insert({
      user_id: user.id,
      method,
      amount_points: points,
      amount_value: amountValue,
      destination: checked.dest,
      status: "pending",
    })
    .select("id, created_at")
    .single();
  if (reqErr || !requestRow) {
    return NextResponse.json({ error: "Could not create your payout request. Please try again." }, { status: 500 });
  }

  const { error: debitErr } = await svc.from("points_ledger").insert({
    user_id: user.id,
    kind: LEDGER_KIND[method],
    amount: -points,
    status: "consumed",
    source_ref: requestRow.id,
  });
  if (debitErr) {
    // Roll the pair back — never leave a request without its debit.
    await svc.from("payout_requests").delete().eq("id", requestRow.id);
    return NextResponse.json({ error: "Could not complete your payout request. Please try again." }, { status: 500 });
  }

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
        destination: checked.dest,
        status: "pending",
        createdAt: requestRow.created_at,
      },
    },
    { status: 201 },
  );
}
