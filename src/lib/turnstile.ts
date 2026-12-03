// Cloudflare Turnstile verification (Security & Correctness
// Review, 3 Dec 2026 — H1 integration points).
//
// The integration is wired end to end — the sign-up form renders
// the widget when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set, and the
// register route verifies the token here when TURNSTILE_SECRET_KEY
// is set — but it stays INERT until Emmanuel adds both keys (the
// site key is his to create in the Cloudflare dashboard; nothing
// here blocks sign-ups while the keys are absent).
export async function verifyTurnstile(
  token: string,
  ip: string,
): Promise<{ ok: boolean; skipped: boolean }> {
  const secret = process.env.TURNSTILE_SECRET_KEY ?? "";
  if (!secret) return { ok: true, skipped: true };
  if (!token) return { ok: false, skipped: false };
  try {
    const form = new URLSearchParams({ secret, response: token });
    if (ip && ip !== "unknown") form.set("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const d = (await r.json().catch(() => ({}))) as { success?: boolean };
    return { ok: !!d.success, skipped: false };
  } catch {
    // A verification outage must not be a silent pass when the
    // check is switched on — fail closed, the user can retry.
    return { ok: false, skipped: false };
  }
}
