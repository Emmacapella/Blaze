"use client";
import { useEffect, useState } from "react";

const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,.45)",
  background: "rgba(255,255,255,.15)", color: "#ffffff", fontSize: 16, marginBottom: 12,
};
const btn: React.CSSProperties = {
  width: "100%", padding: "13px 14px", borderRadius: 10, border: "none", cursor: "pointer",
  background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontSize: 16, fontWeight: 800,
};

export default function ResetPasswordPage() {
  const [checking, setChecking] = useState(true);
  const [accessToken, setAccessToken] = useState("");
  const [tokenHash, setTokenHash] = useState("");
  const [linkEmail, setLinkEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    // Supabase's verify redirect lands here with the recovery session in
    // the URL hash: #access_token=...&type=recovery
    const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
    const hp = new URLSearchParams(hash);
    const qp = new URLSearchParams(window.location.search);
    const token = hp.get("access_token") ?? "";
    setAccessToken(token);
    // Preferred recovery proof (Security Review H2): when the
    // recovery email template links straight here, the URL carries
    // token_hash + email and the server verifies the grant itself
    // instead of trusting a session token.
    setTokenHash(qp.get("token_hash") ?? hp.get("token_hash") ?? "");
    setLinkEmail(qp.get("email") ?? hp.get("email") ?? "");
    setChecking(false);
  }, []);

  async function submit() {
    if (password !== confirm) { setMsg("Passwords do not match."); return; }
    setBusy(true); setMsg("");
    const r = await fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessToken, tokenHash, email: linkEmail, password, confirm }),
    }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r || !r.ok) { setMsg(d.error ?? "Something went wrong. Please request a new reset link."); return; }
    // The old session token may not match the new password state — clear
    // it so the user signs in fresh with the new password.
    localStorage.removeItem("blaze_token");
    localStorage.removeItem("blaze_user");
    setDone(true);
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
      <h1 style={{ fontSize: 30, margin: "14px 0 6px" }}>Set a new password</h1>

      {checking && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, color: "#EDE9FE" }}>
          <div style={{ width: 26, height: 26, borderRadius: "50%", border: "3px solid rgba(255,255,255,.25)", borderTopColor: "#F59E0B", animation: "blaze-spin 0.8s linear infinite" }} />
          Checking your reset link…
        </div>
      )}

      {!checking && !accessToken && !tokenHash && !done && (
        <div style={{ background: "rgba(219,39,119,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 12, padding: "16px" }}>
          <div style={{ fontWeight: 800, marginBottom: 6 }}>⏰ This link is invalid or has expired</div>
          <p style={{ color: "#FCE7F3", fontSize: 14, margin: 0 }}>
            Reset links work once and don't last long. Request a fresh one and open it straight away.
          </p>
          <p style={{ margin: "14px 0 0" }}>
            <a href="/forgot-password" style={{ color: "#FDE68A", fontWeight: 800 }}>Request a new reset link →</a>
          </p>
        </div>
      )}

      {!checking && (accessToken || tokenHash) && !done && (
        <>
          <p style={{ color: "#EDE9FE", marginTop: 0 }}>Choose a new password for your Blaze account — at least 8 characters.</p>
          {msg && <div style={{ background: "rgba(219,39,119,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 10, padding: "10px 14px", margin: "14px 0" }}>{msg}</div>}
          <input style={input} type="password" placeholder="New password (8+ characters)" aria-label="New password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <input style={input} type="password" placeholder="Repeat new password" aria-label="Repeat new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          <button style={{ ...btn, opacity: busy || password.length < 8 || !confirm ? 0.55 : 1 }} disabled={busy || password.length < 8 || !confirm} onClick={submit}>
            {busy ? "Saving…" : "Set new password"}
          </button>
        </>
      )}

      {done && (
        <div style={{ background: "rgba(22,163,74,.30)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 12, padding: "16px" }}>
          <div style={{ fontWeight: 800, marginBottom: 6 }}>✅ Password updated</div>
          <p style={{ color: "#ECFDF5", fontSize: 14, margin: 0 }}>
            Your new password is set. Sign in with it to get back to your games.
          </p>
          <p style={{ margin: "14px 0 0" }}>
            <a href="/account" style={{ color: "#FDE68A", fontWeight: 800 }}>Sign in →</a>
          </p>
        </div>
      )}
    </main>
  );
}
