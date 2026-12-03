import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { settleTokens, tokensSummary, userFromToken } from "@/lib/accounts";
import { claimDaily, claimMission } from "@/lib/rewards";

export const dynamic = "force-dynamic";

// Part 20 — POST /api/rewards/claim: claim today's daily-streak bonus
// (body {type:"daily"}) or a completed daily mission
// (body {type:"mission", id}). Everything is validated server-side:
// identity from the verified Bearer token only, amounts and progress
// computed in src/lib/rewards.ts, flagged accounts get nothing, and a
// second claim for the same day/mission is rejected via the
// tokens_ledger source_ref marker (check-then-insert — tokens_ledger
// has no unique source_ref index). Rewards are TOKENS in tokens_ledger,
// flowing through the normal settlement/conversion gate.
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
  if (profile.flagged) return NextResponse.json({ error: "This account has been suspended." }, { status: 403 });

  let body: { type?: string; id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }

  const result = body.type === "daily"
    ? await claimDaily(svc, user.id)
    : body.type === "mission" && typeof body.id === "string"
      ? await claimMission(svc, user.id, body.id)
      : null;
  if (!result) return NextResponse.json({ error: "Invalid claim" }, { status: 400 });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  // Settle any tokens that are already due (including this reward in the
  // 0-hour interim mode), mirroring submit-score, then return fresh state.
  await settleTokens(svc, user.id);
  return NextResponse.json({
    ok: true,
    tokensAwarded: result.tokensAwarded,
    state: result.state,
    tokens: await tokensSummary(svc, user.id),
  });
}
