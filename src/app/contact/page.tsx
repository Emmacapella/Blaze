"use client";
import { useState } from "react";
import PublicShell from "@/components/PublicShell";
import { SUPPORT_PHONE_DISPLAY, SUPPORT_TELEGRAM_URL, SUPPORT_WHATSAPP_URL } from "@/lib/site";

const input: React.CSSProperties = {
  width: "100%", padding: "12px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,.45)",
  background: "rgba(255,255,255,.15)", color: "#ffffff", fontSize: 16, marginBottom: 12,
};

export default function ContactPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [website, setWebsite] = useState(""); // honeypot — real users never see or fill this
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState("");

  async function submit() {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/support", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, message, website }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error ?? "Something went wrong. Please try again."); setBusy(false); return; }
      setDone(true);
    } catch {
      setErr("Could not send — check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <PublicShell kicker="Contact" title="Talk to the Blaze team">
      <p style={{ color: "#EDE9FE", fontSize: 16, lineHeight: 1.6, marginTop: 10 }}>
        Payout questions, account problems, or feedback — send it here. If it's about your account,
        use the email address on the account so we can find you fast.
      </p>

      <div className="pub-card">
        <h2>💬 Message Blaze support</h2>
        <p>
          Reach us on WhatsApp or Telegram at <b>{SUPPORT_PHONE_DISPLAY}</b>.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 14 }}>
          <a href={SUPPORT_WHATSAPP_URL} target="_blank" rel="noreferrer" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "11px 18px", borderRadius: 12, background: "#22C55E", color: "#052E16", fontWeight: 900, textDecoration: "none" }}>
            WhatsApp
          </a>
          <a href={SUPPORT_TELEGRAM_URL} target="_blank" rel="noreferrer" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "11px 18px", borderRadius: 12, background: "#38BDF8", color: "#082F49", fontWeight: 900, textDecoration: "none" }}>
            Telegram
          </a>
        </div>
      </div>

      <div className="pub-card">
        {done ? (
          <div role="status" aria-live="polite" style={{ textAlign: "center", padding: "14px 6px" }}>
            <div style={{ fontSize: 40 }}>✅</div>
            <h2 style={{ marginTop: 8 }}>Message sent</h2>
            <p>Thanks, {name.split(" ")[0] || "player"} — we've got it and will reply to {email}. Keep playing meanwhile. 🔥</p>
            <a href="/account" style={{ display: "inline-block", marginTop: 8, background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontWeight: 900, padding: "12px 24px", borderRadius: 12, textDecoration: "none" }}>Back to the games</a>
          </div>
        ) : (
          <>
            {/* Honeypot: hidden from people and screen readers; bots fill it. */}
            <input type="text" name="contact_ref" tabIndex={-1} autoComplete="off" aria-hidden="true" value={website} onChange={e => setWebsite(e.target.value)}
              style={{ position: "absolute", left: "-9999px", width: 1, height: 1, opacity: 0 }} />
            <input style={input} aria-label="Your name" autoComplete="name" placeholder="Your name" maxLength={80} value={name} onChange={e => setName(e.target.value)} />
            <input style={input} aria-label="Email address" autoComplete="email" placeholder="Email address" type="email" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} />
            <textarea style={{ ...input, minHeight: 130, resize: "vertical", fontFamily: "inherit" }} aria-label="Your message" placeholder="How can we help? (what happened, and what you expected)" maxLength={2000} value={message} onChange={e => setMessage(e.target.value)} />
            {err && <div role="alert" style={{ background: "rgba(219,39,119,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 10, padding: "10px 14px", marginBottom: 12, fontSize: 14 }}>{err}</div>}
            <button onClick={submit} disabled={busy || !name.trim() || !email.trim() || message.trim().length < 5}
              style={{ width: "100%", padding: "13px 14px", borderRadius: 10, border: "none", cursor: "pointer", background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontSize: 16, fontWeight: 800, opacity: busy ? 0.7 : 1 }}>
              {busy ? "Sending…" : "Send message"}
            </button>
            <p style={{ color: "#DDD6FE", fontSize: 12.5, margin: "10px 0 0" }}>We read everything and reply by email. Never share your password — Blaze will never ask for it.</p>
          </>
        )}
      </div>
    </PublicShell>
  );
}
