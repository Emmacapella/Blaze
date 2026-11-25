import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// TEMPORARY diagnostic v3 (supervisor, 25 Nov 2026): show the host each
// Supabase URL env var resolves to, separately. Delete after the fix.
function hostOf(v: string | undefined) {
  if (!v) return null;
  try { return new URL(v).host; } catch { return "invalid"; }
}
export async function GET() {
  return NextResponse.json({
    nextPublicUrlHost: hostOf(process.env.NEXT_PUBLIC_SUPABASE_URL),
    nextUrlHost: hostOf(process.env.NEXT_SUPABASE_URL),
    nextPublicAnonKeySet: Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    nextAnonKeySet: Boolean(process.env.NEXT_SUPABASE_ANON_KEY),
    serviceKeySet: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
  });
}
