import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// POST /api/support — contact-form messages from /contact.
// The frontend is never trusted: everything is re-validated here, capped,
// and inserted with the service role into public.support_messages.
// Until Emmanuel runs supabase/migration-007-support-messages.sql the table
// does not exist; the route then answers a graceful 503 (the contact page
// shows a friendly "try again soon" message, never a stack trace).
const NAME_MAX = 80;
const EMAIL_MAX = 254;
const MESSAGE_MAX = 2000;
const MESSAGE_MIN = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function POST(req: Request) {
  let body: unknown;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const b = (body ?? {}) as Record<string, unknown>;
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
    // Most likely the migration has not been run yet — degrade gracefully.
    return NextResponse.json({ error: "Support is not available right now. Please try again soon." }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
