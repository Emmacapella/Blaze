import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

// GET + POST /api/admin/settings — read/write admin_settings. Admin-only.
//
// Writes are constrained by a server-side KEY WHITELIST (below) and every
// value's shape is validated server-side before it is stored — the frontend
// is never trusted, so a tampered client cannot write arbitrary keys
// (e.g. 'admins' or 'revenue_share_percent') or malformed values through
// this route. Note the seeded breaker key in older installs is
// 'circuit_breaker_level'; the whitelisted editor key is 'circuit_breaker'
// per the Part 10 brief.

const NUMERIC_KEYS = [
  "min_convert_points",
  "min_payout_usdt_points",
  "min_payout_naira_points",
  "min_payout_data_points",
  "points_hold_days",
] as const;

const SETTINGS_WHITELIST = [
  "conversion",
  ...NUMERIC_KEYS,
  "naira_per_usdt",
  "token_settlement",
  "data_bundles",
  "tournament_pool_usdt",
  "tournament_fund",
  "circuit_breaker",
  "bootstrap_pool",
  "earn_caps",
  "ridamsub_funding",
] as const;

type WhitelistKey = (typeof SETTINGS_WHITELIST)[number];

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPosInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v) && v >= 0;

/** Returns an error string, or null when the value's shape is valid. */
function validateValue(key: WhitelistKey, v: unknown): string | null {
  switch (key) {
    case "conversion": {
      if (!v || typeof v !== "object" || Array.isArray(v)) return "conversion must be an object {points, usdt, mb}";
      const c = v as Record<string, unknown>;
      if (!isPosInt(c.points) || c.points === 0) return "conversion.points must be a positive integer";
      if (!isNum(c.usdt) || c.usdt < 0) return "conversion.usdt must be a number >= 0";
      if (!isNum(c.mb) || c.mb < 0) return "conversion.mb must be a number >= 0";
      return null;
    }
    case "naira_per_usdt":
    case "tournament_pool_usdt":
      return isNum(v) && v >= 0 ? null : `${key} must be a number >= 0`;
    case "token_settlement": {
      if (!v || typeof v !== "object" || Array.isArray(v)) return "token_settlement must be an object";
      const t = v as Record<string, unknown>;
      if (t.mode !== "timed_auto" && t.mode !== "revenue") return 'token_settlement.mode must be "timed_auto" or "revenue"';
      if (t.auto_after_hours !== undefined && (!isNum(t.auto_after_hours) || t.auto_after_hours < 0)) return "token_settlement.auto_after_hours must be a number >= 0";
      if (t.credit_percent !== undefined && (!isNum(t.credit_percent) || t.credit_percent < 0 || t.credit_percent > 100)) return "token_settlement.credit_percent must be 0-100";
      return null;
    }
    case "data_bundles": {
      if (!Array.isArray(v) || v.length === 0) return "data_bundles must be a non-empty array";
      for (const b of v as Record<string, unknown>[]) {
        if (!b || typeof b.network !== "string" || !b.network) return "each bundle needs a network name";
        if (!isNum(b.gb) || b.gb <= 0) return "each bundle needs gb > 0";
        if (!isPosInt(b.points) || b.points === 0) return "each bundle needs points (positive integer)";
        if (typeof b.validity !== "string" || !b.validity) return "each bundle needs a validity string";
      }
      return null;
    }
    case "tournament_fund": {
      // The settled-revenue split: {player_pct, tournament_pct, margin_pct}.
      // Each 0-100 and the three MUST sum to 100 — a split that doesn't add
      // up would silently create or destroy money, so it is rejected here.
      if (!v || typeof v !== "object" || Array.isArray(v)) return "tournament_fund must be an object {player_pct, tournament_pct, margin_pct}";
      const f = v as Record<string, unknown>;
      for (const k of ["player_pct", "tournament_pct", "margin_pct"] as const) {
        if (!isNum(f[k]) || (f[k] as number) < 0 || (f[k] as number) > 100) return `tournament_fund.${k} must be a number 0-100`;
      }
      const sum = (f.player_pct as number) + (f.tournament_pct as number) + (f.margin_pct as number);
      if (Math.abs(sum - 100) > 0.001) return `tournament_fund percentages must sum to 100 (got ${sum})`;
      return null;
    }
    case "bootstrap_pool": {
      // The float pool (migrations 018 + 019): {total_usd, active} plus
      // optional estimate controls. total_usd caps the sum of
      // OUTSTANDING advances — raising it is the only top-up, and it is
      // always manual, here or in SQL.
      if (!v || typeof v !== "object" || Array.isArray(v)) return "bootstrap_pool must be an object {total_usd, active}";
      const b = v as Record<string, unknown>;
      if (!isNum(b.total_usd) || b.total_usd < 0) return "bootstrap_pool.total_usd must be a number >= 0";
      if (typeof b.active !== "boolean") return "bootstrap_pool.active must be a boolean";
      if (b.fallback_usd_per_token !== undefined && (!isNum(b.fallback_usd_per_token) || b.fallback_usd_per_token < 0)) return "bootstrap_pool.fallback_usd_per_token must be a number >= 0";
      if (b.estimate_haircut !== undefined && (!isNum(b.estimate_haircut) || b.estimate_haircut < 0 || b.estimate_haircut > 1)) return "bootstrap_pool.estimate_haircut must be a number 0-1";
      return null;
    }
    case "earn_caps": {
      // Earn-platform caps (Security Review C4, migration-023): daily
      // earn-token ceiling per user + hourly session-creation caps.
      // Every field is optional in storage (code defaults apply) but
      // any field present must be an integer >= 0.
      if (!v || typeof v !== "object" || Array.isArray(v)) return "earn_caps must be an object";
      const c = v as Record<string, unknown>;
      for (const k of ["daily_tokens_per_user", "sessions_per_user_per_hour", "sessions_per_ip_per_hour", "sessions_per_device_per_hour"] as const) {
        if (c[k] !== undefined && !isPosInt(c[k])) return `earn_caps.${k} must be an integer >= 0`;
      }
      return null;
    }
    case "ridamsub_funding": {
      // Just-in-time funding (Variant A): the RidamSub virtual account
      // the admin transfers each approved data payout's exact plan cost
      // to. Display-only account details, entered by the owner from his
      // RidamSub dashboard — never hardcoded in code. Empty strings =
      // not set yet; the admin screen says so instead of inventing one.
      if (!v || typeof v !== "object" || Array.isArray(v)) return "ridamsub_funding must be an object {bank, account_number, account_name}";
      const f = v as Record<string, unknown>;
      for (const k of ["bank", "account_number", "account_name"] as const) {
        if (f[k] !== undefined && (typeof f[k] !== "string" || (f[k] as string).length > 80)) {
          return `ridamsub_funding.${k} must be a string of at most 80 characters`;
        }
      }
      return null;
    }
    case "circuit_breaker": {
      if (typeof v === "string" && ["low", "medium", "high"].includes(v)) return null;
      if (isNum(v) && v >= 0) return null;
      return 'circuit_breaker must be "low", "medium", "high" or a number >= 0';
    }
    default:
      // The plain numeric minimums / hold-days keys.
      return isPosInt(v) ? null : `${key} must be an integer >= 0`;
  }
}

async function gateAdmin(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return { error: NextResponse.json({ error: "Not configured" }, { status: 503 }) };
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return { error: NextResponse.json({ error: gate.error }, { status: gate.status }) };
  return { svc };
}

export async function GET(req: Request) {
  const g = await gateAdmin(req);
  if ("error" in g) return g.error;
  const { data, error } = await g.svc
    .from("admin_settings")
    .select("key, value, updated_at")
    .in("key", [...SETTINGS_WHITELIST]);
  if (error) return NextResponse.json({ error: "Could not load settings" }, { status: 500 });
  const settings: Record<string, unknown> = {};
  const updatedAt: Record<string, string> = {};
  for (const row of data ?? []) { settings[row.key] = row.value; updatedAt[row.key] = row.updated_at; }
  return NextResponse.json({ settings, updatedAt, whitelist: [...SETTINGS_WHITELIST] });
}

export async function POST(req: Request) {
  const g = await gateAdmin(req);
  if ("error" in g) return g.error;

  let body: { settings?: unknown } & Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const incoming = (body.settings && typeof body.settings === "object" ? body.settings : body) as Record<string, unknown>;
  const keys = Object.keys(incoming);
  if (keys.length === 0) return NextResponse.json({ error: "No settings provided" }, { status: 400 });

  const notAllowed = keys.filter((k) => !(SETTINGS_WHITELIST as readonly string[]).includes(k));
  if (notAllowed.length > 0) {
    return NextResponse.json({ error: `Keys not editable here: ${notAllowed.join(", ")}` }, { status: 400 });
  }
  for (const k of keys) {
    const err = validateValue(k as WhitelistKey, incoming[k]);
    if (err) return NextResponse.json({ error: err }, { status: 400 });
  }

  const nowIso = new Date().toISOString();
  for (const k of keys) {
    const { error } = await g.svc
      .from("admin_settings")
      .upsert({ key: k, value: incoming[k], updated_at: nowIso }, { onConflict: "key" });
    if (error) return NextResponse.json({ error: `Could not save ${k}` }, { status: 500 });
  }
  return NextResponse.json({ ok: true, saved: keys });
}
