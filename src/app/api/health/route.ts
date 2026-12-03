import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Public health check (Security Review L3): returns { ok: true } and
// NOTHING else. This route used to report which environment variables
// were set and a schema error code — free reconnaissance for anyone
// probing the deployment. Deeper diagnostics belong behind admin
// auth, never on a public endpoint.
export async function GET() {
  return NextResponse.json({ ok: true });
}
