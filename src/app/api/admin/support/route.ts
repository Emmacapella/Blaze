import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

// GET /api/admin/support — the contact-form inbox. Admin-only, gated by
// requireAdmin exactly like every other /api/admin/* route (401 without a
// valid token, 403 for a signed-in non-admin). Read-only v1: messages come
// from public.support_messages (written by POST /api/support since
// migration-007), newest first, limit 100. The table has no read/reply
// flags and none are added here.
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { data, error } = await svc
    .from("support_messages")
    .select("id, name, email, message, created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load support messages" }, { status: 500 });

  return NextResponse.json({
    messages: (data ?? []).map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      message: m.message,
      createdAt: m.created_at,
    })),
  });
}
