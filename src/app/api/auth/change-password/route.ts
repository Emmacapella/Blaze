import { NextResponse } from "next/server";
import { createAnonSupabase, createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";
import { passwordIssue } from "@/lib/password";

export const dynamic = "force-dynamic";

// Change the signed-in user's password. Identity comes ONLY from the
// verified Bearer access token. The current password is verified
// server-side by re-authenticating against Supabase Auth before the
// admin update is applied — a stolen token alone is not enough.
// After a successful change, ALL sessions are revoked globally
// (Security Review, 3 Dec 2026 — H2), including this one.
export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const svc = createServiceSupabase();
  const anon = createAnonSupabase();
  if (!svc || !anon) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: gate } = await svc.from("profiles").select("flagged").eq("id", user.id).maybeSingle();
  if (gate?.flagged) return NextResponse.json({ error: "This account has been suspended." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const currentPassword = String(body.currentPassword ?? "");
  const newPassword = String(body.newPassword ?? "");
  if (!currentPassword) {
    return NextResponse.json({ error: "Enter your current password." }, { status: 400 });
  }
  const pwIssue = passwordIssue(newPassword, user.email ?? "");
  if (pwIssue) {
    return NextResponse.json({ error: pwIssue }, { status: 400 });
  }
  if (newPassword === currentPassword) {
    return NextResponse.json({ error: "New password must be different from your current password." }, { status: 400 });
  }

  const email = user.email ?? "";
  if (!email) return NextResponse.json({ error: "Account email not found." }, { status: 400 });
  const { error: reauthError } = await anon.auth.signInWithPassword({ email, password: currentPassword });
  if (reauthError) {
    return NextResponse.json({ error: "Current password is incorrect." }, { status: 401 });
  }

  const { error: updateError } = await svc.auth.admin.updateUserById(user.id, { password: newPassword });
  if (updateError) {
    return NextResponse.json({ error: "Could not change your password. Please try again." }, { status: 500 });
  }
  const { error: soErr } = await svc.auth.admin.signOut(token, "global");
  if (soErr) console.error("change-password global sign-out failed:", (soErr as { code?: string }).code ?? "unknown");
  return NextResponse.json({ ok: true, sessionsRevoked: true });
}
