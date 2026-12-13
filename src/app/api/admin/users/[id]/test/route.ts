import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

// POST /api/admin/users/[id]/test { isTest: boolean }
// Admin-only. Marks/unmarks an account as internal/test (migration-020:
// profiles.is_test). Test accounts keep full use of the site, but are
// excluded at read time from every public surface — the payouts wall,
// leaderboards and the public bet feeds. The flag is only ever set here
// (or by SQL); nothing client-supplied can set it.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid user id" }, { status: 400 });

  let body: { isTest?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  if (typeof body.isTest !== "boolean") {
    return NextResponse.json({ error: "Body must be {isTest: boolean}" }, { status: 400 });
  }

  const { data, error } = await svc
    .from("profiles")
    .update({ is_test: body.isTest })
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: "Could not update test flag — has migration-020 been run?" }, { status: 500 });
  if (!data) return NextResponse.json({ error: "User not found" }, { status: 404 });
  return NextResponse.json({ ok: true, isTest: body.isTest });
}
