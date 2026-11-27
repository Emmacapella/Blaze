import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";

export const dynamic = "force-dynamic";

// Complete a password reset. The client sends the recovery access_token
// from the email link's URL hash; identity is resolved ONLY from that
// verified token server-side, then the password is set via the admin
// API. Validation is server-side: >= 8 chars and password === confirm.
export async function POST(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const body = await req.json().catch(() => ({}));
  const accessToken = String(body.accessToken ?? "");
  const password = String(body.password ?? "");
  const confirm = String(body.confirm ?? "");

  if (password.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }
  if (password !== confirm) {
    return NextResponse.json({ error: "Passwords do not match." }, { status: 400 });
  }
  const user = await userFromToken(svc, accessToken);
  if (!user) {
    return NextResponse.json({ error: "This reset link is invalid or has expired. Please request a new one." }, { status: 401 });
  }

  const { error } = await svc.auth.admin.updateUserById(user.id, { password });
  if (error) {
    return NextResponse.json({ error: "Could not set your new password. Please request a new reset link." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
