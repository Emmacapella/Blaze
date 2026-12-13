import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { bearerToken, requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

// POST /api/admin/users/[id]/flag { flagged: boolean, reason?: string }
// Admin-only. A flagged account is blocked from submitting game scores
// (enforced server-side in /api/games/submit-score). Unflagging clears the
// stored flag reason.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const gate = await requireAdmin(svc, bearerToken(req));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid user id" }, { status: 400 });

  let body: { flagged?: unknown; reason?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  if (typeof body.flagged !== "boolean") {
    return NextResponse.json({ error: "Body must be {flagged: boolean}" }, { status: 400 });
  }
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";

  const { data, error } = await svc
    .from("profiles")
    .update({ flagged: body.flagged, flag_reason: body.flagged ? (reason || "Flagged by admin") : null })
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: "Could not update flag" }, { status: 500 });
  if (!data) return NextResponse.json({ error: "User not found" }, { status: 404 });
  return NextResponse.json({ ok: true, flagged: body.flagged });
}
