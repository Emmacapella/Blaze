import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { settleTokens, userFromToken } from "@/lib/accounts";
import { getRewardsState } from "@/lib/rewards";

export const dynamic = "force-dynamic";

// Part 20 — GET /api/rewards: the caller's daily streak state and today's
// missions with progress. Identity comes ONLY from the verified Bearer
// token; streak/mission state is derived server-side from tokens_ledger
// markers + game_scores (see src/lib/rewards.ts). Flagged accounts get
// nothing, same as score submission.
export async function GET(req: Request) {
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

  await settleTokens(svc, user.id);
  const state = await getRewardsState(svc, user.id);
  return NextResponse.json(state);
}
