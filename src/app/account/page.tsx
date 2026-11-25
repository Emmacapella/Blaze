"use client";
import { useEffect, useState } from "react";

const COUNTRIES = [
  "Nigeria","Ghana","Kenya","South Africa","United States","United Kingdom",
  "Canada","India","Pakistan","Bangladesh","Philippines","Indonesia",
  "Egypt","Morocco","Algeria","Angola","Ethiopia","Uganda","Tanzania",
  "Cameroon","Senegal","Ivory Coast","Zambia","Zimbabwe","Mozambique",
  "Brazil","Mexico","Germany","France","Spain","Italy","Netherlands",
  "United Arab Emirates","Saudi Arabia","Turkey","Australia","Other",
];

type BlazeUser = { id: string; email: string; displayName: string | null; country: string | null; flagged?: boolean };
type Points = { pending: number; available: number };

function fingerprint(): string {
  const parts = [
    navigator.userAgent, navigator.language, String(navigator.hardwareConcurrency ?? ""),
    `${screen.width}x${screen.height}x${screen.colorDepth}`,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    String(navigator.maxTouchPoints ?? ""),
  ].join("|");
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < parts.length; i++) {
    const ch = parts.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return `fp_${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
}

const input: React.CSSProperties = {
  width: "100%", padding: "12px 14px", borderRadius: 10, border: "1px solid #44403c",
  background: "#1c1917", color: "#fafaf9", fontSize: 16, marginBottom: 12,
};
const btn: React.CSSProperties = {
  width: "100%", padding: "13px 14px", borderRadius: 10, border: "none", cursor: "pointer",
  background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontSize: 16, fontWeight: 800,
};

export default function AccountPage() {
  const [user, setUser] = useState<BlazeUser | null>(null);
  const [points, setPoints] = useState<Points>({ pending: 0, available: 0 });
  const [step, setStep] = useState<"form" | "code">("form");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [country, setCountry] = useState("Nigeria");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [fp, setFp] = useState("");

  useEffect(() => {
    setFp(fingerprint());
    const raw = localStorage.getItem("blaze_user");
    if (raw) {
      try {
        const u = JSON.parse(raw) as BlazeUser;
        setUser(u);
        fetch(`/api/auth/me?userId=${u.id}`).then(r => r.json()).then(d => {
          if (d.user) { setUser(d.user); setPoints(d.points); localStorage.setItem("blaze_user", JSON.stringify(d.user)); }
        }).catch(() => {});
      } catch { /* ignore */ }
    }
  }, []);

  async function sendCode() {
    setBusy(true); setMsg("");
    const r = await fetch("/api/auth/request-otp", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) { setMsg(d.error ?? "Could not send the code."); return; }
    setStep("code");
    setMsg("Code sent — check your email inbox (and spam folder).");
  }

  async function verify() {
    setBusy(true); setMsg("");
    const r = await fetch("/api/auth/verify-otp", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, token: code, displayName, country, fingerprint: fp, userAgent: navigator.userAgent }),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) { setMsg(d.error ?? "Verification failed."); return; }
    setUser(d.user); setPoints(d.points);
    localStorage.setItem("blaze_user", JSON.stringify(d.user));
  }

  function logout() {
    localStorage.removeItem("blaze_user");
    setUser(null); setStep("form"); setCode(""); setMsg("");
  }

  return (
    <main style={{ maxWidth: 480, margin: "0 auto", padding: "32px 20px 64px" }}>
      <div style={{ fontSize: 26, fontWeight: 800 }}>🔥 BLAZE</div>
      <h1 style={{ fontSize: 30, margin: "14px 0 6px" }}>{user ? "Your account" : "Create your account"}</h1>
      <p style={{ color: "#d6d3d1", marginTop: 0 }}>
        {user ? "Verified by email. Your points and progress live here." : "Sign up or log in with your email — we'll send you a one-time code. No password needed."}
      </p>

      {msg && <div style={{ background: "#292524", border: "1px solid #44403c", borderRadius: 10, padding: "10px 14px", margin: "14px 0" }}>{msg}</div>}

      {!user && step === "form" && (
        <div>
          <input style={input} placeholder="Display name" value={displayName} onChange={e => setDisplayName(e.target.value)} />
          <input style={input} placeholder="Email address" type="email" value={email} onChange={e => setEmail(e.target.value)} />
          <select style={input} value={country} onChange={e => setCountry(e.target.value)}>
            {COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <button style={btn} disabled={busy || !email} onClick={sendCode}>{busy ? "Sending…" : "Email me a code"}</button>
          <p style={{ color: "#a8a29e", fontSize: 13 }}>
            One account per person and per device. Fair-play checks keep Blaze honest for everyone.
          </p>
        </div>
      )}

      {!user && step === "code" && (
        <div>
          <input style={{ ...input, letterSpacing: 6, fontSize: 22, textAlign: "center" }}
            placeholder="••••••" inputMode="numeric" maxLength={6} value={code}
            onChange={e => setCode(e.target.value.replace(/\D/g, ""))} />
          <button style={btn} disabled={busy || code.length < 6} onClick={verify}>{busy ? "Checking…" : "Verify & continue"}</button>
          <button onClick={() => setStep("form")} style={{ background: "none", border: "none", color: "#fb923c", marginTop: 12, cursor: "pointer" }}>
            ← Use a different email
          </button>
        </div>
      )}

      {user && (
        <div>
          <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 16, padding: 20 }}>
            <div style={{ fontWeight: 800, fontSize: 18 }}>{user.displayName || "Blaze player"}</div>
            <div style={{ color: "#d6d3d1" }}>{user.email}</div>
            <div style={{ color: "#d6d3d1" }}>{user.country ?? ""} · <span style={{ color: "#4ade80" }}>✓ Email verified</span></div>
            {user.flagged && <div style={{ color: "#f87171", marginTop: 8 }}>This account is flagged for review.</div>}
            <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
              <div style={{ flex: 1, background: "#0c0a09", borderRadius: 12, padding: 14, textAlign: "center" }}>
                <div style={{ fontSize: 24, fontWeight: 800 }}>{points.available}</div>
                <div style={{ color: "#a8a29e", fontSize: 13 }}>Available points</div>
              </div>
              <div style={{ flex: 1, background: "#0c0a09", borderRadius: 12, padding: 14, textAlign: "center" }}>
                <div style={{ fontSize: 24, fontWeight: 800 }}>{points.pending}</div>
                <div style={{ color: "#a8a29e", fontSize: 13 }}>Pending points</div>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 12 }}>Device: {fp.slice(0, 14)}… · 1 account per device</div>
          </div>
          <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
            <a href="/hub" style={{ flex: 1, textAlign: "center", padding: "12px", borderRadius: 10, background: "#292524", color: "#fafaf9", textDecoration: "none", fontWeight: 700 }}>Play games</a>
            <button onClick={logout} style={{ flex: 1, padding: "12px", borderRadius: 10, background: "none", border: "1px solid #44403c", color: "#fafaf9", cursor: "pointer", fontWeight: 700 }}>Log out</button>
          </div>
        </div>
      )}
    </main>
  );
}
