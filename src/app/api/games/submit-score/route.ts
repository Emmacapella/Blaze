import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { pointsSummary, userFromToken } from "@/lib/accounts";
import { GAMES, tokensForScore, type GameKey } from "@/lib/games";

export const dynamic = "force-dynamic";

// A finished game submits ONLY a game key and a final score, with the
// player's access token. Everything else — identity, plausibility,
// points, hold period — is decided here on the server.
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

  let body: { game?: string; score?: number };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }

  const game = body.game as GameKey;
  const cfg = GAMES[game];
  if (!cfg) return NextResponse.json({ error: "Unknown game" }, { status: 400 });

  const score = body.score;
  if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > cfg.maxScore) {
    return NextResponse.json({ error: "Score out of range" }, { status: 400 });
  }

  // Rate limit: a real round takes time. Reject impossibly fast repeats.
  const { data: last } = await svc
    .from("game_scores")
    .select("created_at")
    .eq("user_id", user.id).eq("game", game)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (last) {
    const elapsed = (Date.now() - new Date(last.created_at).getTime()) / 1000;
    if (elapsed < cfg.minSecondsBetweenPlays) {
      return NextResponse.json(
        { error: "Too fast — finish a real round first", retryAfterSeconds: Math.ceil(cfg.minSecondsBetweenPlays - elapsed) },
        { status: 429 },
      );
    }
  }

  // Games earn TOKENS. Tokens convert into points automatically on
  // approval (see settleTokens in src/lib/accounts.ts).
  const tokens = tokensForScore(game, score);
  const { data: scoreRow, error: scoreErr } = await svc
    .from("game_scores")
    .insert({ user_id: user.id, game, score, points_awarded: tokens, validated: true })
    .select("id").single();
  if (scoreErr || !scoreRow) return NextResponse.json({ error: "Could not save score" }, { status: 500 });

  let availableAt: string | null = null;
  if (tokens > 0) {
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

  const { settleTokens, tokensSummary } = await import("@/lib/accounts");
  await settleTokens(svc, user.id);
  return NextResponse.json({
    ok: true, game, score,
    tokensAwarded: tokens,
    pointsAwarded: tokens, // legacy field name kept for older game pages
    availableAt,
    totals: await pointsSummary(svc, user.id),
    tokens: await tokensSummary(svc, user.id),
  });
}
