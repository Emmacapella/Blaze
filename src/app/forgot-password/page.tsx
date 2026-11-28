"use client";
import { useState } from "react";

const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,.45)",
  background: "rgba(255,255,255,.15)", color: "#ffffff", fontSize: 16, marginBottom: 12,
};
const btn: React.CSSProperties = {
  width: "100%", padding: "13px 14px", borderRadius: 10, border: "none", cursor: "pointer",
  background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontSize: 16, fontWeight: 800,
};

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit() {
    setBusy(true);
    await fetch("/api/auth/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    }).catch(() => null);
    setBusy(false);
    // The API always answers ok — the page says the same either way, so
    // nobody can use this form to check whether an email is registered.
    setSent(true);
  }

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(440px,94vw);margin:0 auto;padding:28px 0 48px}
        body{background-color:#2D1B69;background-image:linear-gradient(180deg,#2D1B69 0%,#5B21B6 48%,#86198F 100%);background-attachment:fixed}
        :focus-visible{outline:3px solid #FDE68A;outline-offset:2px;border-radius:6px}
        input::placeholder{color:#DDD6FE}
      `}</style>
      <div style={{ fontSize: 26, fontWeight: 800 }}>🔥 BLAZE</div>
      <h1 style={{ fontSize: 30, margin: "14px 0 6px" }}>Forgot your password?</h1>
      <p style={{ color: "#EDE9FE", marginTop: 0 }}>
        Enter the email you signed up with and we'll send you a link to set a new password.
      </p>

      {sent ? (
        <div style={{ background: "rgba(22,163,74,.30)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 12, padding: "16px" }}>
          <div style={{ fontWeight: 800, marginBottom: 6 }}>📧 Check your inbox</div>
          <p style={{ color: "#ECFDF5", fontSize: 14, margin: 0 }}>
            If an account exists for that email, a reset link is on its way. Open it on this device and choose a new password.
          </p>
          <p style={{ margin: "14px 0 0" }}>
            <a href="/account" style={{ color: "#FDE68A", fontWeight: 800 }}>← Back to sign in</a>
          </p>
        </div>
      ) : (
        <>
          <input style={input} placeholder="Email address" aria-label="Email address" autoComplete="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button style={{ ...btn, opacity: busy || !email.includes("@") ? 0.55 : 1 }} disabled={busy || !email.includes("@")} onClick={submit}>
            {busy ? "Sending…" : "Send reset link"}
          </button>
          <p style={{ marginTop: 14 }}>
            <a href="/account" style={{ color: "#DDD6FE", fontWeight: 700, fontSize: 14 }}>← Back to sign in</a>
          </p>
        </>
      )}
    </main>
  );
}
