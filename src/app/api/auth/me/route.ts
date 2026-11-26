import { NextResponse } from "next/server";
import { createServiceSupabase, supabaseConfig } from "@/lib/supabase";
import { pointsSummary, settleTokens, tokensSummary, userFromToken } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Identity comes ONLY from the verified access token in the Authorization
// header. No client-supplied user id is accepted or trusted.
export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: profile } = await svc
    .from("profiles")
    .select("id, email, display_name, country, flagged")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
  await settleTokens(svc, user.id);
  const dbHost = (() => { try { return new URL(supabaseConfig().url).host; } catch { return "bad"; } })();
  return NextResponse.json({
    buildTag: "unify-1",
    dbHost,
    user: { id: profile.id, email: profile.email, displayName: profile.display_name, country: profile.country, flagged: profile.flagged },
    points: await pointsSummary(svc, user.id),
    tokens: await tokensSummary(svc, user.id),
  });
}
