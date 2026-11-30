import { createServiceSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// Part 8 — /ads.txt, served from admin_settings key "ads_txt".
// Adsterra (and buyers generally) read /ads.txt to verify Blaze is
// authorised to sell its own inventory. The stored value is either one
// string with a line per row or an array of lines, exactly as the network
// provides them, e.g.:
//   "adsterra.com, <publisher id>, DIRECT"
// Until Emmanuel pastes those lines this serves a comment-only file, which
// is valid ads.txt and authorises nobody. Lines are sanity-filtered (no
// markup, bounded length) so a bad paste can never turn this into an HTML
// or script response.
const EMPTY = "# Blaze ads.txt — no ad networks configured yet.\n";
const CACHE_OK = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";

function linesFrom(raw: unknown): string[] {
  const rows: unknown[] = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\r?\n/) : [];
  const out: string[] = [];
  for (const r of rows) {
    if (typeof r !== "string") continue;
    const line = r.trim();
    if (!line || line.length > 300 || /[<>]/.test(line)) continue;
    out.push(line);
  }
  return out;
}

export async function GET() {
  const svc = createServiceSupabase();
  if (!svc) {
    return new Response(EMPTY, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const { data, error } = await svc.from("admin_settings").select("value").eq("key", "ads_txt").maybeSingle();
  if (error) {
    // Never let an outage get stuck serving an empty ads.txt as if it were
    // the real one — no-store, and the body stays comment-only.
    console.error("[ads.txt] admin_settings read failed:", error.code ?? error.message);
    return new Response(EMPTY, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const lines = linesFrom(data?.value);
  const body = lines.length > 0 ? lines.join("\n") + "\n" : EMPTY;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": CACHE_OK } });
}
