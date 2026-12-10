import type { SupabaseClient } from "@supabase/supabase-js";

// RidamSub data vending — server-only. The API token lives in the
// RIDAMSUB_API_TOKEN environment variable (Vercel), never in the repo,
// the database or any client response. While the variable is unset the
// integration is dormant and data payouts complete manually, exactly as
// before — the same pattern as the push (VAPID) integration.
//
// API behaviour verified live on 29 Nov 2026 with the owner's token:
//   POST /api/data/  {network, mobile_number, plan, Ported_number, ident}
//     header: Authorization: Token <token>
//     success -> the transaction object (Status "successful", numeric id)
//     failure -> {"error": ["<reason>"]} and NOTHING is recorded on their
//     side: insufficient-balance and wrong-network-number attempts are
//     rejected before processing and never appear in their history.
//   GET /api/data/   -> {count, results: [transactions]} — reconciliation.
//   GET /api/user/   -> HTTP 500 on their side (broken); do not rely on it.
// The platform validates that the phone number belongs to the network
// BEFORE checking the wallet balance. Wallet balance was ₦8 at test time.

const BASE = "https://ridamsub.com/api";

/** RidamSub network IDs (1 = MTN confirmed live; the rest are the
 *  platform's standard list and Glo = 2 was confirmed by its error text). */
export const RIDAMSUB_NETWORK_IDS: Record<string, number> = {
  MTN: 1,
  Glo: 2,
  "9mobile": 3,
  Airtel: 4,
};

/** Bundle -> RidamSub plan ID, from the owner's price list (29 Nov 2026):
 *  MTN 1 GB = plan 7 (₦350 SME weekly), MTN 5 GB = plan 11 (₦1,500 SME
 *  monthly), Airtel 1 GB = plan 298 (₦350 Awoof, 3-day), Airtel 3 GB =
 *  plan 293 (₦800 Awoof, weekly), Glo 1 GB = plan 221 (₦400 Corporate
 *  Gifting, monthly). RidamSub lists NO 9mobile data plans, so 9mobile
 *  payouts stay manual. A bundle in admin_settings "data_bundles" may
 *  carry its own "plan_id", which wins over this table. */
export const RIDAMSUB_PLAN_FALLBACK: Record<string, number> = {
  "MTN:1": 7,
  "MTN:5": 11,
  "Airtel:1": 298,
  "Airtel:3": 293,
  "Glo:1": 221,
  // TEMPORARY (3 Dec 2026): Glo 200 MB = plan 219 (₦84, 14 days) — added
  // only so the first live approve→vend test can run through the real
  // payout path. Remove with the data_bundles settings entry after the test.
  "Glo:0.2": 219,
};

/** Exact provider cost per plan ID, in naira, from the owner's RidamSub
 *  price list (verified 29 Nov 2026; Glo 200 MB ₦84 verified 3 Dec 2026
 *  and charged exactly that on the first live vend). Just-in-time funding
 *  (Variant A, approved 10 Dec 2026) transfers THIS amount to the
 *  RidamSub virtual account per approved payout, so the wallet rests at
 *  ~₦0. A data_bundles entry may carry its own "cost_ngn", which wins
 *  over this table — the no-code lever if RidamSub reprices a plan. A
 *  plan with no known cost is never funded on a guess (see
 *  ridamsubFundingQuote). */
export const RIDAMSUB_PLAN_COST_NGN: Record<number, number> = {
  7: 350,    // MTN 1 GB SME weekly
  11: 1500,  // MTN 5 GB SME monthly
  298: 350,  // Airtel 1 GB Awoof 3-day
  293: 800,  // Airtel 3 GB Awoof weekly
  221: 400,  // Glo 1 GB Corporate Gifting monthly
  219: 84,   // Glo 200 MB 14-day (temporary test bundle)
};

export function ridamsubConfigured(): boolean {
  return typeof process.env.RIDAMSUB_API_TOKEN === "string" && process.env.RIDAMSUB_API_TOKEN.length > 0;
}

async function ridamsubFetch(path: string, init?: RequestInit): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45_000);
  try {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      signal: ctrl.signal,
      cache: "no-store",
      headers: {
        Authorization: `Token ${process.env.RIDAMSUB_API_TOKEN}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve the RidamSub plan ID for a bundle: the admin_settings
 *  data_bundles entry's own plan_id wins; the built-in table is the
 *  fallback. Returns null when no plan exists (manual fulfilment). */
export async function resolveRidamsubPlanId(svc: SupabaseClient, network: string, gb: number): Promise<number | null> {
  const { data } = await svc.from("admin_settings").select("value").eq("key", "data_bundles").maybeSingle();
  const bundles = Array.isArray(data?.value) ? (data.value as Array<Record<string, unknown>>) : [];
  const match = bundles.find((b) => b && b.network === network && b.gb === gb);
  if (match && typeof match.plan_id === "number" && Number.isInteger(match.plan_id) && match.plan_id > 0) {
    return match.plan_id;
  }
  return RIDAMSUB_PLAN_FALLBACK[`${network}:${gb}`] ?? null;
}

export type FundingQuote =
  | { kind: "manual" }
  | { kind: "failed"; error: string }
  | { kind: "quote"; planId: number; amountNgn: number };

/**
 * Just-in-time funding quote for a DATA payout (Variant A): decides —
 * WITHOUT vending — whether approving this payout should park it in
 * awaiting_funding, and for exactly how much. Mirrors
 * fulfilDataPayout's preconditions so the two can never disagree about
 * whether the integration applies: "manual" when the token is unset or
 * no plan exists (9mobile), "failed" when the payout data is incomplete
 * or the plan's exact cost is unknown (never fund on a guessed amount —
 * set "cost_ngn" on the data_bundles entry), else the exact naira cost.
 */
export async function ridamsubFundingQuote(
  svc: SupabaseClient,
  destination: Record<string, unknown> | null,
): Promise<FundingQuote> {
  if (!ridamsubConfigured()) return { kind: "manual" };
  const dest = (destination ?? {}) as DataDestination;
  const network = typeof dest.network === "string" ? dest.network : "";
  const phoneRaw = typeof dest.phone === "string" ? dest.phone : "";
  const gb = typeof dest.gb === "number" ? dest.gb : Number(dest.gb);
  if (!network || !phoneRaw || !Number.isFinite(gb)) {
    return { kind: "failed", error: "This payout is missing its network, phone number or bundle size, so it cannot be sent automatically" };
  }
  const { data } = await svc.from("admin_settings").select("value").eq("key", "data_bundles").maybeSingle();
  const bundles = Array.isArray(data?.value) ? (data.value as Array<Record<string, unknown>>) : [];
  const match = bundles.find((b) => b && b.network === network && b.gb === gb);
  const planId = match && typeof match.plan_id === "number" && Number.isInteger(match.plan_id) && match.plan_id > 0
    ? match.plan_id
    : RIDAMSUB_PLAN_FALLBACK[`${network}:${gb}`] ?? null;
  if (planId == null || RIDAMSUB_NETWORK_IDS[network] == null) return { kind: "manual" };
  const amountNgn = match && typeof match.cost_ngn === "number" && Number.isFinite(match.cost_ngn) && match.cost_ngn > 0
    ? match.cost_ngn
    : RIDAMSUB_PLAN_COST_NGN[planId];
  if (amountNgn == null) {
    return { kind: "failed", error: `No exact RidamSub cost is configured for plan ${planId} (${network} ${gb} GB), so this payout cannot enter just-in-time funding. Set "cost_ngn" on its data_bundles entry in admin settings, then approve again.` };
  }
  return { kind: "quote", planId, amountNgn };
}

export type VendResult =
  | { ok: true; transactionId: number | null; providerStatus: string; planAmount: string | null; apiResponse: string | null }
  | { ok: false; error: string };

/** One vend attempt. `phoneLocal` must be in 0… format (the API's own
 *  records use it). `ident` is our unique reference for the attempt. */
export async function vendData(args: { networkId: number; planId: number; phoneLocal: string; ident: string }): Promise<VendResult> {
  let out: { status: number; json: Record<string, unknown> | null };
  try {
    out = await ridamsubFetch("/data/", {
      method: "POST",
      body: JSON.stringify({
        network: args.networkId,
        mobile_number: args.phoneLocal,
        plan: args.planId,
        Ported_number: false,
        ident: args.ident,
      }),
    });
  } catch {
    return { ok: false, error: "Could not reach the data provider (network timeout) — safe to approve again to retry" };
  }
  const j = out.json;
  if (!j) return { ok: false, error: `Data provider returned an unreadable response (HTTP ${out.status})` };
  if (Array.isArray(j.error) && j.error.length > 0) {
    return { ok: false, error: j.error.map((e) => String(e)).join(" ") };
  }
  if (typeof j.error === "string" && j.error) return { ok: false, error: j.error };
  const status = typeof j.Status === "string" ? j.Status : "";
  if (status === "successful" || typeof j.id === "number") {
    return {
      ok: true,
      transactionId: typeof j.id === "number" ? j.id : null,
      providerStatus: status || "unknown",
      planAmount: typeof j.plan_amount === "string" ? j.plan_amount : null,
      apiResponse: typeof j.api_response === "string" ? j.api_response : null,
    };
  }
  return { ok: false, error: `Data provider did not confirm the vend (status: ${status || "empty response"})` };
}

/** Look up a previous attempt by our ident (reconciliation after an
 *  ambiguous timeout, before any retry is allowed to vend again). */
export async function findRidamsubTransaction(ident: string): Promise<{ id: number; status: string } | null> {
  try {
    for (let page = 1; page <= 3; page++) {
      const { json } = await ridamsubFetch(`/data/${page > 1 ? `?page=${page}` : ""}`);
      const results = Array.isArray(json?.results) ? (json.results as Array<Record<string, unknown>>) : [];
      const hit = results.find((r) => r && r.ident === ident);
      if (hit) return { id: typeof hit.id === "number" ? hit.id : 0, status: typeof hit.Status === "string" ? hit.Status : "" };
      if (!json?.next) break;
    }
  } catch { /* reconciliation is best-effort; absence is not proof */ }
  return null;
}

type DataDestination = {
  network?: unknown; phone?: unknown; gb?: unknown;
  provider_status?: unknown; provider_ref?: unknown; provider_attempts?: unknown;
  [key: string]: unknown;
};

export type FulfilOutcome =
  | { kind: "manual" }
  | { kind: "vended"; ref: string; transactionId: number | null }
  | { kind: "failed"; error: string };

/**
 * Attempt automatic fulfilment of a pending DATA payout. Returns "manual"
 * when the integration cannot apply (token unset, or no RidamSub plan for
 * the bundle) — the caller then completes the payout the manual way.
 * Double-vend safety: the attempt (with its ident) is recorded on the
 * payout row BEFORE the provider call, and any retry first reconciles
 * that ident against the provider's transaction list.
 */
export async function fulfilDataPayout(
  svc: SupabaseClient,
  payout: { id: string; destination: Record<string, unknown> | null },
): Promise<FulfilOutcome> {
  if (!ridamsubConfigured()) return { kind: "manual" };
  const dest = (payout.destination ?? {}) as DataDestination;
  const network = typeof dest.network === "string" ? dest.network : "";
  const phoneRaw = typeof dest.phone === "string" ? dest.phone : "";
  const gb = typeof dest.gb === "number" ? dest.gb : Number(dest.gb);
  if (!network || !phoneRaw || !Number.isFinite(gb)) {
    return { kind: "failed", error: "This payout is missing its network, phone number or bundle size, so it cannot be sent automatically" };
  }
  const planId = await resolveRidamsubPlanId(svc, network, gb);
  const networkId = RIDAMSUB_NETWORK_IDS[network];
  if (planId == null || networkId == null) return { kind: "manual" };

  const saveDest = async (patch: Record<string, unknown>) => {
    const merged = { ...(payout.destination ?? {}), ...patch };
    await svc.from("payout_requests").update({ destination: merged }).eq("id", payout.id);
    payout.destination = merged;
  };

  // Already vended on a previous approval whose completion write was lost.
  if (dest.provider_status === "vended" && typeof dest.provider_ref === "string") {
    return { kind: "vended", ref: dest.provider_ref, transactionId: null };
  }

  // Reconcile a previous attempt before risking a second vend.
  const prevRef = typeof dest.provider_ref === "string" ? dest.provider_ref : null;
  if (prevRef && dest.provider_status === "vend_requested") {
    const tx = await findRidamsubTransaction(prevRef);
    if (tx && tx.status === "successful") {
      await saveDest({ provider_status: "vended", provider_txn: String(tx.id) });
      return { kind: "vended", ref: prevRef, transactionId: tx.id || null };
    }
  }

  const attempts = (typeof dest.provider_attempts === "number" ? dest.provider_attempts : 0) + 1;
  const ident = `blaze-${payout.id.slice(0, 8)}-${attempts}`;
  await saveDest({ provider: "ridamsub", provider_status: "vend_requested", provider_ref: ident, provider_attempts: attempts });

  const phoneLocal = phoneRaw.startsWith("+234") ? `0${phoneRaw.slice(4)}` : phoneRaw;
  const res = await vendData({ networkId, planId, phoneLocal, ident });
  if (!res.ok) {
    await saveDest({ provider_status: "vend_failed", provider_error: res.error });
    return { kind: "failed", error: res.error };
  }
  await saveDest({
    provider_status: "vended",
    provider_txn: res.transactionId != null ? String(res.transactionId) : "",
    provider_plan_amount: res.planAmount ?? "",
    provider_error: "",
  });
  return { kind: "vended", ref: ident, transactionId: res.transactionId };
}
