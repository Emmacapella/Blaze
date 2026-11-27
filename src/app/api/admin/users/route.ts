import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

// GET /api/admin/users?q=<search> — searchable user list. Admin-only.
// Search matches email or display name (server-side ilike; the term is
// stripped of PostgREST filter metacharacters before use).
export async function GET(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const q = (new URL(req.url).searchParams.get("q") ?? "").replace(/[%_,().]/g, " ").trim();
  let query = svc
    .from("profiles")
    .select("id, email, display_name, country, flagged, flag_reason, created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (q) query = query.or(`email.ilike.%${q}%,display_name.ilike.%${q}%`);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: "Could not load users" }, { status: 500 });

  return NextResponse.json({
    users: (data ?? []).map((p) => ({
      id: p.id,
      email: p.email,
      displayName: p.display_name,
      country: p.country,
      flagged: p.flagged,
      flagReason: p.flag_reason,
      createdAt: p.created_at,
    })),
  });
}
