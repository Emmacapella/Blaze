import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Diagnostic endpoint removed after the 25 Nov 2026 split-brain fix.
export async function GET() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}
