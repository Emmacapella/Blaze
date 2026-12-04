import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { clientIp, rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

// POST /api/support — contact-form messages from /contact.
// The frontend is never trusted: everything is re-validated here, capped,
// and inserted with the service role into public.support_messages.
// Until Emmanuel runs supabase/migration-007-support-messages.sql the table
// does not exist; the route then answers a graceful 503 (the contact page
// shows a friendly "try again soon" message, never a stack trace).
//
// Abuse protection (this endpoint is public and writes to the database):
//  - request body capped (a legitimate message is < 3 KB),
//  - per-IP rate limit (best-effort, see lib/rateLimit.ts),
//  - hidden "website" honeypot field: real people never fill it, bots do.
//    Bots get a fake success so they don't learn they were filtered.
const NAME_MAX = 80;
const EMAIL_MAX = 254;
const MESSAGE_MAX = 2000;
const MESSAGE_MIN = 5;
const BODY_MAX_BYTES = 8 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LIMIT = 5; // messages
const WINDOW_MS = 10 * 60 * 1000; // per 10 minutes, per IP

export async function POST(req: Request) {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > BODY_MAX_BYTES) {
    return NextResponse.json({ error: "Your message is too large." }, { status: 413 });
  }

  const rl = await rateLimit(`support:${clientIp(req)}`, LIMIT, WINDOW_MS);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "You're sending messages too quickly. Please wait a few minutes and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  let body: unknown;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const b = (body ?? {}) as Record<string, unknown>;

  // Honeypot: a filled hidden field means a bot. Pretend it worked, store nothing.
  if (typeof b.website === "string" && b.website.trim() !== "") {
    return NextResponse.json({ ok: true });
  }

  const name = typeof b.name === "string" ? b.name.trim() : "";
  const email = typeof b.email === "string" ? b.email.trim() : "";
  const message = typeof b.message === "string" ? b.message.trim() : "";

  if (name.length < 1 || name.length > NAME_MAX) {
    return NextResponse.json({ error: `Please give your name (up to ${NAME_MAX} characters).` }, { status: 400 });
  }
  if (email.length < 3 || email.length > EMAIL_MAX || !EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Please give a valid email address." }, { status: 400 });
  }
  if (message.length < MESSAGE_MIN || message.length > MESSAGE_MAX) {
    return NextResponse.json({ error: `Your message must be between ${MESSAGE_MIN} and ${MESSAGE_MAX} characters.` }, { status: 400 });
  }

  const svc = createServiceSupabase();
  if (!svc) {
    return NextResponse.json({ error: "Support is not available right now. Please try again soon." }, { status: 503 });
  }
  const { error } = await svc.from("support_messages").insert({ name, email, message });
  if (error) {
    // Most likely the migration has not been run yet — degrade gracefully,
    // but leave a trace in the server logs so it isn't a silent failure.
    console.error("[support] insert failed:", error.code ?? error.message);
    return NextResponse.json({ error: "Support is not available right now. Please try again soon." }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
