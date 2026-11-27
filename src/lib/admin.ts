import type { SupabaseClient, User } from "@supabase/supabase-js";
import { userFromToken } from "@/lib/accounts";

// Part 10 — Admin authorization (server-side, non-negotiable).
//
// SECURITY PRINCIPLE (Emmanuel's standing rule): nothing from the frontend
// is trusted. An admin is identified ONLY by:
//   1. a verified Supabase access token (Authorization: Bearer) resolved
//      server-side via userFromToken — never a client-supplied user id; AND
//   2. that user's id appearing in the admin_settings key 'admins'
//      (a jsonb array of user ids, edited only via SQL / service role).
// Every /api/admin/* route must call requireAdmin before reading or writing
// anything, and must return NO admin data when it fails. The service-role
// key never leaves the server (this module is only imported by route
// handlers, never by client components).

export type AdminCheck =
  | { ok: true; user: User }
  | { ok: false; status: 401 | 403; error: string };

export async function requireAdmin(svc: SupabaseClient, token: string): Promise<AdminCheck> {
  const user = await userFromToken(svc, token);
  if (!user) return { ok: false, status: 401, error: "Not signed in" };
  const { data, error } = await svc
    .from("admin_settings")
    .select("value")
    .eq("key", "admins")
    .maybeSingle();
  if (error) return { ok: false, status: 403, error: "Admin access not configured" };
  const admins = Array.isArray(data?.value) ? (data.value as unknown[]) : [];
  if (!admins.includes(user.id)) return { ok: false, status: 403, error: "Admin access required" };
  return { ok: true, user };
}

/** Extract the Bearer token from a request — the only identity channel. */
export function bearerToken(req: Request): string {
  const auth = req.headers.get("authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}
