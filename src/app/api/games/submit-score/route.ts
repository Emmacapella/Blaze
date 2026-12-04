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
// race; the session consume below is a single atomic UPDATE, so it
// cannot be raced, and the plausibility bounds read a server-side
// started_at the client cannot forge.)
//
// Session contract (for game clients):
//   - sessionId is REQUIRED. A submit without one fails closed:
//     400 { code: "SESSION_REQUIRED" }.
//   - The first well-formed submit CONSUMES the session, accepted or
//     not. Reusing it (or another user's, another game's, an unknown
//     id) fails: 409 { code: "SESSION_INVALID" }.
//   - A session must not overlap the user's previous consumed session
//     for the same game (it must have started after that one was
//     submitted): 409 { code: "SESSION_OVERLAP" }.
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

  // --- Session gate (C4) -------------------------------------------------
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) {
    return NextResponse.json(
      { error: "A game session is required — start the game via /api/games/start first", code: "SESSION_REQUIRED" },
      { status: 400 },
    );
  }
  // Consume atomically: the UPDATE only lands where the session is
  // still unused and belongs to this user and this game. Two parallel
  // submits of the same session cannot both pass — the statement takes
  // the row lock and the loser matches no row.
  const { data: consumed } = await svc
    .from("game_sessions")
    .update({ used_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("user_id", user.id)
    .eq("game", game)
    .is("used_at", null)
    .select("started_at")
    .maybeSingle();
  if (!consumed) {
    return NextResponse.json(
      { error: "Session is invalid, already used, or not yours", code: "SESSION_INVALID" },
      { status: 409 },
    );
  }
  const startedAtMs = new Date(consumed.started_at).getTime();
  const elapsedSec = (Date.now() - startedAtMs) / 1000;
  if (elapsedSec > SESSION_MAX_AGE_SEC) {
    return NextResponse.json(
      { error: "Session expired — start a new game", code: "SESSION_EXPIRED" },
      { status: 400 },
    );
  }
  if (elapsedSec < cfg.minDurationSec) {
    return NextResponse.json(
      { error: "Too fast — finish a real round first", code: "SCORE_TOO_FAST", minDurationSec: cfg.minDurationSec, elapsedSec: Math.floor(elapsedSec) },
      { status: 422 },
    );
  }
  const maxPlausible = Math.floor(cfg.maxPointsPerSecond * elapsedSec);
  if (score > maxPlausible) {
    return NextResponse.json(
      { error: "Score is not plausible for the round's duration", code: "SCORE_IMPLAUSIBLE", maxScoreForDuration: maxPlausible },
      { status: 422 },
    );
  }
  // No overlapping sessions per user + game: this session must have
  // STARTED after the user's previous session for this game was
  // consumed. Pre-opening a stack of sessions and submitting them
  // together fails here — every one of them started before the
  // previous was used.
  const { data: prev } = await svc
    .from("game_sessions")
    .select("used_at")
    .eq("user_id", user.id).eq("game", game)
    .not("used_at", "is", null)
    .neq("id", sessionId)
    .order("used_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (prev?.used_at && startedAtMs <= new Date(prev.used_at).getTime()) {
    return NextResponse.json(
      { error: "Session overlaps your previous play — start a fresh game after submitting", code: "SESSION_OVERLAP" },
      { status: 409 },
    );
  }

  // Games earn TOKENS. Tokens convert into points automatically on
  // approval (see settleTokens in src/lib/accounts.ts).
  const earnedTokens = tokensForScore(game, score);
  const caps = await getEarnCaps(svc);

  // availableAt follows the settlement mode and does not depend on
  // the cap, so it is computed up front and handed to the credit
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

  // Per-user daily earn cap (admin_settings "earn_caps"): the score
  // still records (leaderboards and missions stay honest), but token
  // credit stops at the day's allowance.
  //
  // Recheck N3: the cap check, the score insert and the ledger insert
  // run inside ONE SQL function (credit_earn_tokens, migration-028)
  // under a per-user advisory lock. The previous shape — read today's
  // total here, then insert — let parallel submits across different
  // games all read the same pre-cap total and overshoot the day
  // together. If the function is missing (migration-028 not run yet)
  // the legacy path below runs unchanged; it is the only window in
  // which the race survives, and it closes when 028 lands.
  let tokens = earnedTokens;
  let dailyCapReached = false;
  let credited = false;
  {
    const { data: creditRows, error: creditErr } = await svc.rpc("credit_earn_tokens", {
      p_user_id: user.id, p_game: game, p_score: score,
      p_want_tokens: earnedTokens, p_daily_cap: caps.dailyTokensPerUser,
      p_available_at: availableAt,
    });
    const credit = Array.isArray(creditRows) ? creditRows[0] : creditRows;
    if (!creditErr && credit && typeof credit.awarded === "number") {
      tokens = credit.awarded;
      dailyCapReached = !!credit.capped;
      credited = true;
    }
  }
  if (!credited) {
    if (earnedTokens > 0 && caps.dailyTokensPerUser >= 0) {
      const dayStart = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
      const { data: todayRows } = await svc
        .from("tokens_ledger").select("amount")
        .eq("user_id", user.id).eq("kind", "earn_game")
        .gte("created_at", dayStart);
      const todayTokens = (todayRows ?? []).reduce((s, r) => s + Number(r.amount || 0), 0);
      const allowance = Math.max(0, caps.dailyTokensPerUser - todayTokens);
      if (earnedTokens > allowance) { tokens = allowance; dailyCapReached = true; }
    }

    const { data: scoreRow, error: scoreErr } = await svc
      .from("game_scores")
      .insert({ user_id: user.id, game, score, points_awarded: tokens, validated: true })
      .select("id").single();
    if (scoreErr || !scoreRow) return NextResponse.json({ error: "Could not save score" }, { status: 500 });

    if (tokens > 0) {
      const { error: ledgerErr } = await svc.from("tokens_ledger").insert({
        user_id: user.id, kind: "earn_game", amount: tokens,
        status: "pending", available_at: availableAt, source_ref: scoreRow.id,
      });
      if (ledgerErr) {
        // Fallback while migration-004 (tokens_ledger) has not been run yet:
        // credit as pending points exactly like before, so games never break.
        const { error: fallbackErr } = await svc.from("points_ledger").insert({
          user_id: user.id, kind: "earn_game", amount: tokens,
          status: "pending", available_at: availableAt, source_ref: scoreRow.id,
        });
        if (fallbackErr) return NextResponse.json({ error: "Could not credit tokens" }, { status: 500 });
      }
    }
  }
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
