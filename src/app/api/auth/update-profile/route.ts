import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Update the signed-in user's display name. Identity comes ONLY from the
// verified Bearer access token — the client cannot name another user.
// Validation is server-side: trimmed, 2–30 characters, no control chars.
export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: gate } = await svc.from("profiles").select("flagged").eq("id", user.id).maybeSingle();
  if (gate?.flagged) return NextResponse.json({ error: "This account has been suspended." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const displayName = String(body.displayName ?? "").trim();
  if (displayName.length < 2 || displayName.length > 30) {
    return NextResponse.json({ error: "Display name must be 2–30 characters." }, { status: 400 });
  }
  if (/[\u0000-\u001f\u007f]/.test(displayName)) {
    return NextResponse.json({ error: "Display name contains invalid characters." }, { status: 400 });
  }

  const { data: profile, error } = await svc
    .from("profiles")
    .update({ display_name: displayName })
    .eq("id", user.id)
    .select("id, email, display_name, country, flagged, created_at")
    .maybeSingle();
  if (error || !profile) {
    return NextResponse.json({ error: "Could not update your profile. Please try again." }, { status: 500 });
  }
  return NextResponse.json({
    user: {
      id: profile.id,
      email: profile.email,
      displayName: profile.display_name,
      country: profile.country,
      flagged: profile.flagged,
      createdAt: profile.created_at,
    },
  });
}
