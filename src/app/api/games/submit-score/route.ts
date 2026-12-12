import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { pointsSummary, userFromToken } from "@/lib/accounts";
import { GAMES, SESSION_MAX_AGE_SEC, getEarnCaps, tokensForScore, type GameKey } from "@/lib/games";

export const dynamic = "force-dynamic";

// A finished game submits a game key, a final score and the id of the
// server-side session the play ran in (POST /api/games/start), with
// the player's access token. Everything else — identity, session
// validity, plausibility, token value, hold period — is decided here
// on the server. (Security Review C4: scores were previously accepted
// on a check-then-insert timing check that parallel submits could
// race; migration-031's submit_earn_session now consumes the session,
// checks plausibility and all-games overlap, and credits in ONE
// transaction under a per-user advisory lock.)
//
// Session contract (for game clients):
//   - sessionId is REQUIRED. A submit without one fails closed:
//     400 { code: "SESSION_REQUIRED" }.
//   - The first well-formed submit CONSUMES the session, accepted or
//     not. Reusing it (or another user's, another game's, an unknown
//     id) fails: 409 { code: "SESSION_INVALID" }.
//   - One creditable earn session per user across ALL games: a session
//     must have started after the user's previous consumed earn
//     session, in any game, was submitted. Overlapping sessions are
//     consumed and rejected: 409 { code: "SESSION_OVERLAP" }.
//   - Age bounds: older than SESSION_MAX_AGE_SEC -> 400
//     { code: "SESSION_EXPIRED" }; younger than the game's
//     minDurationSec -> 422 { code: "SCORE_TOO_FAST" }; a score above
//     maxPointsPerSecond x age -> 422 { code: "SCORE_IMPLAUSIBLE" }.
//   - Earn tokens are capped per user per day (admin_settings
//     "earn_caps"): the score still records, tokensAwarded is the
//     capped amount and dailyCapReached is true when the cap bit.
export async function POST(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: profile } = await svc
    .from("profiles").select("flagged").eq("id", user.id).maybeSingle();
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
  if (profile.flagged) return NextResponse.json({ error: "Account flagged for review" }, { status: 403 });

  let body: { game?: string; score?: number; sessionId?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }

  const game = body.game as GameKey;
  const cfg = GAMES[game];
  if (!cfg) return NextResponse.json({ error: "Unknown game" }, { status: 400 });

  const score = body.score;
  if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > cfg.maxScore) {
    return NextResponse.json({ error: "Score out of range" }, { status: 400 });
  }

  // --- Session gate (C4 + migration-031 all-games overlap) ----------
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) {
    return NextResponse.json(
      { error: "A game session is required — start the game via /api/games/start first", code: "SESSION_REQUIRED" },
      { status: 400 },
    );
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
    return NextResponse.json(
      { error: "Session is invalid, already used, or not yours", code: "SESSION_INVALID" },
      { status: 409 },
    );
  }

  // Games earn TOKENS. Tokens convert into points automatically on
  // approval (see settleTokens in src/lib/accounts.ts).
  const earnedTokens = tokensForScore(game, score);
  const caps = await getEarnCaps(svc);

  // availableAt follows the settlement mode and does not depend on
  // the cap, so it is computed up front and handed to the SQL
  // function, which writes the ledger row under the lock.
  let availableAt: string | null = null;
  if (earnedTokens > 0) {
    const { getTokenSettlement } = await import("@/lib/accounts");
    const settleCfg = await getTokenSettlement(svc);
    if (settleCfg.mode === "timed_auto") {
      availableAt = new Date(Date.now() + settleCfg.autoAfterHours * 3600_000).toISOString();
    } else {
      const { data: holdSetting } = await svc
        .from("admin_settings").select("value").eq("key", "points_hold_days").maybeSingle();
      const holdDays = typeof holdSetting?.value === "number" ? holdSetting.value : 0;
      availableAt = new Date(Date.now() + holdDays * 86400_000).toISOString();
    }
  }

  // Migration-031: session consumption, expiry/min-duration/
  // maxPointsPerSecond, overlap against the previous consumed earn
  // session in ANY game, and credit_earn_tokens' daily-cap/score/
  // ledger writes all run in one transaction under the per-user
  // advisory lock. Parallel pre-opened sessions therefore serialise:
  // exactly one valid submit credits; the others are consumed and
  // rejected as SESSION_OVERLAP. There is deliberately NO fallback:
  // if migration-031 has not run, this RPC error fails closed.
  const { data: submitRows, error: submitErr } = await svc.rpc("submit_earn_session", {
    p_user_id: user.id, p_session_id: sessionId, p_game: game, p_score: score,
    p_min_duration_sec: cfg.minDurationSec,
    p_max_points_per_second: cfg.maxPointsPerSecond,
    p_max_age_sec: SESSION_MAX_AGE_SEC,
    p_want_tokens: earnedTokens, p_daily_cap: caps.dailyTokensPerUser,
    p_available_at: availableAt,
  });
  const submit = Array.isArray(submitRows) ? submitRows[0] : submitRows;
  if (submitErr || !submit || typeof submit.status !== "string") {
    return NextResponse.json({ error: "Could not credit your score — please try again" }, { status: 500 });
  }
  if (submit.status === "invalid") {
    return NextResponse.json(
      { error: "Session is invalid, already used, or not yours", code: "SESSION_INVALID" },
      { status: 409 },
    );
  }
  if (submit.status === "expired") {
    return NextResponse.json(
      { error: "Session expired — start a new game", code: "SESSION_EXPIRED" },
      { status: 400 },
    );
  }
  if (submit.status === "too_fast") {
    return NextResponse.json(
      { error: "Too fast — finish a real round first", code: "SCORE_TOO_FAST", minDurationSec: cfg.minDurationSec, elapsedSec: Math.floor(Number(submit.elapsed_sec) || 0) },
      { status: 422 },
    );
  }
  if (submit.status === "implausible") {
    return NextResponse.json(
      { error: "Score is not plausible for the round's duration", code: "SCORE_IMPLAUSIBLE", maxScoreForDuration: Number(submit.max_plausible) || 0 },
      { status: 422 },
    );
  }
  if (submit.status === "overlap") {
    return NextResponse.json(
      { error: "Session overlaps your previous play — start a fresh game after submitting", code: "SESSION_OVERLAP" },
      { status: 409 },
    );
  }
  if (submit.status !== "ok" || typeof submit.awarded !== "number") {
    return NextResponse.json({ error: "Could not credit your score — please try again" }, { status: 500 });
  }
  const tokens = submit.awarded;
  const dailyCapReached = !!submit.capped;
  if (tokens === 0) availableAt = null;

  const { settleTokens, tokensSummary } = await import("@/lib/accounts");
  await settleTokens(svc, user.id);
  return NextResponse.json({
    ok: true, game, score,
    tokensAwarded: tokens,
    pointsAwarded: tokens, // legacy field name kept for older game pages
    dailyCapReached,
    availableAt,
    totals: await pointsSummary(svc, user.id),
    tokens: await tokensSummary(svc, user.id),
  });
}
