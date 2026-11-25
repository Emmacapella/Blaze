import { NextResponse } from "next/server";
import { createAnonSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { email } = await req.json().catch(() => ({}));
  if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  const anon = createAnonSupabase();
  if (!anon) return NextResponse.json({ error: "Auth is not configured yet." }, { status: 503 });
  const { error } = await anon.auth.signInWithOtp({
    email: email.toLowerCase().trim(),
    options: { shouldCreateUser: true },
  });
  if (error) return NextResponse.json({ error: error.message, code: error.code ?? null, status: error.status ?? null }, { status: 400 });
  return NextResponse.json({ ok: true });
}
