import { NextResponse } from "next/server";
import { createServiceSupabase, supabaseConfig } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// Connection check only: reports WHICH env vars are present (never values)
// and whether the Blaze schema tables answer a query.
export async function GET() {
  const cfg = supabaseConfig();
  const body: Record<string, unknown> = {
    supabaseUrlSet: cfg.hasUrl,
    publicKeySet: cfg.hasPublicKey,
    serviceKeySet: cfg.hasServiceKey,
    schemaReady: null,
  };
  const svc = createServiceSupabase();
  if (svc) {
    const { error } = await svc.from("admin_settings").select("key").limit(1);
    if (!error) {
      body.schemaReady = true;
    } else {
      body.schemaReady = false;
      body.schemaError = error.code ?? error.message;
    }
  }
  return NextResponse.json(body);
}
