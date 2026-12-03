"use client";
import { useEffect, useState } from "react";

// Landing page for Supabase's sign-up confirmation link
// (confirmation-link verification, Emmanuel, 3 Dec 2026). The exact
// URL Emmanuel must allow-list in Supabase is:
//   https://bidblaze.xyz/confirm-email
//
// After Supabase verifies the link it redirects here with the new
// session in the URL hash (#access_token=...) — the same pattern as
// /reset-password. A failed or expired link arrives with an error in
// the hash/query instead; both get a human message and a resend
// form, never a dead end.
const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,.45)",
  background: "rgba(255,255,255,.15)", color: "#ffffff", fontSize: 16, marginBottom: 12,
};
const btn: React.CSSProperties = {
  display: "block", textAlign: "center", width: "100%", boxSizing: "border-box", padding: "13px 14px", borderRadius: 10, border: "none", cursor: "pointer",
  background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontSize: 16, fontWeight: 800, textDecoration: "none", fontFamily: "inherit",
};

export default function ConfirmEmailPage() {
  const [checking, setChecking] = useState(true);
  const [verified, setVerified] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
    const hp = new URLSearchParams(hash);
    const qp = new URLSearchParams(window.location.search);
    const token = hp.get("access_token") ?? "";
    const err = hp.get("error_description") ?? qp.get("error_description") ?? hp.get("error") ?? qp.get("error") ?? "";
    if (token) {
      // The link verified the email AND signed the player in — keep
      // the session exactly the way the lobby expects it.
      localStorage.setItem("blaze_token", token);
      setVerified(true);
    } else if (err) {
      setLinkError(err.replace(/\+/g, " "));
    }
    setChecking(false);
  }, []);

  async function resend() {
    setBusy(true); setMsg("");
    const r = await fetch("/api/auth/resend-confirmation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (r && r.status === 429) { setMsg(d.error ?? "Please wait a bit before asking for another confirmation email."); return; }
    if (!r) { setMsg("Couldn't send just now — check your connection and try again."); return; }
    setMsg("If that email has an unverified Blaze account, a fresh confirmation link is on its way. Check your inbox (and spam folder).");
  }

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(440px,94vw);margin:0 auto;padding:28px 0 48px}
        body{background-color:#2D1B69;background-image:linear-gradient(180deg,#2D1B69 0%,#5B21B6 48%,#86198F 100%);background-attachment:fixed}
        :focus-visible{outline:3px solid #FDE68A;outline-offset:2px;border-radius:6px}
        input::placeholder{color:#DDD6FE}
        @keyframes blaze-spin{to{transform:rotate(360deg)}}
      `}</style>
      <div style={{ fontSize: 26, fontWeight: 800 }}>🔥 BLAZE</div>
      <h1 style={{ fontSize: 30, margin: "14px 0 6px" }}>Confirm your email</h1>

      {checking && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, color: "#EDE9FE" }}>
          <div style={{ width: 26, height: 26, borderRadius: "50%", border: "3px solid rgba(255,255,255,.25)", borderTopColor: "#F59E0B", animation: "blaze-spin 0.8s linear infinite" }} />
          Checking your confirmation link…
        </div>
      )}

      {!checking && verified && (
        <div style={{ background: "rgba(5,150,105,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 12, padding: "16px" }}>
          <div style={{ fontWeight: 800, marginBottom: 6, fontSize: 17 }}>✅ Email verified</div>
          <p style={{ color: "#ECFDF5", fontSize: 14, margin: "0 0 14px" }}>
            Your email is confirmed and payouts are unlocked. You're signed in — jump straight in.
          </p>
          <a href="/account" style={btn}>Continue to Blaze →</a>
        </div>
      )}

      {!checking && !verified && (
        <>
          {linkError ? (
            <div style={{ background: "rgba(219,39,119,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 12, padding: "16px", marginBottom: 16 }}>
              <div style={{ fontWeight: 800, marginBottom: 6 }}>⏰ This link is invalid or has expired</div>
              <p style={{ color: "#FCE7F3", fontSize: 14, margin: 0 }}>
                Confirmation links work once and don't last long. Ask for a fresh one below and click it soon after it arrives.
              </p>
            </div>
          ) : (
            <p style={{ color: "#EDE9FE", fontSize: 14.5, lineHeight: 1.55 }}>
              Need a new confirmation link? Enter the email you signed up with and we'll send a fresh one.
            </p>
          )}
          <label htmlFor="ce-email" style={{ display: "block", fontWeight: 700, fontSize: 13.5, marginBottom: 6 }}>Email address</label>
          <input id="ce-email" style={input} type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="button" style={btn} onClick={resend} disabled={busy || !email}>
            {busy ? "Sending…" : "Send a fresh confirmation link"}
          </button>
          {msg && <div style={{ background: "rgba(255,255,255,.14)", border: "1px solid rgba(255,255,255,.35)", borderRadius: 10, padding: "10px 14px", marginTop: 14, fontSize: 14 }}>{msg}</div>}
          <p style={{ marginTop: 18, fontSize: 14 }}>
            <a href="/account" style={{ color: "#FCD34D", fontWeight: 700 }}>← Back to Blaze</a>
          </p>
        </>
      )}
    </main>
  );
}
