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
const tabBtn = (active: boolean): React.CSSProperties => ({
  flex: 1, padding: "11px", borderRadius: 10, cursor: "pointer", fontWeight: 800, fontSize: 15,
  border: "1px solid #44403c",
  background: active ? "#f97316" : "#1c1917",
  color: active ? "#1c0a00" : "#fafaf9",
});

export default function AccountPage() {
  const [user, setUser] = useState<BlazeUser | null>(null);
  const [points, setPoints] = useState<Points>({ pending: 0, available: 0 });
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [country, setCountry] = useState("Nigeria");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [fp, setFp] = useState("");

  useEffect(() => {
    setFp(fingerprint());
    const raw = localStorage.getItem("blaze_user");
    const token = localStorage.getItem("blaze_token") ?? "";
    if (raw && token) {
      try {
        const u = JSON.parse(raw) as BlazeUser;
        setUser(u);
        fetch(`/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).then(d => {
          if (d.user) { setUser(d.user); setPoints(d.points); localStorage.setItem("blaze_user", JSON.stringify(d.user)); }
          else { localStorage.removeItem("blaze_user"); localStorage.removeItem("blaze_token"); setUser(null); }
        }).catch(() => {});
      } catch { /* ignore */ }
    }
  }, []);

  async function submit() {
    setBusy(true); setMsg("");
    const path = mode === "signup" ? "/api/auth/register" : "/api/auth/login";
    const payload: Record<string, string> = { email, password, fingerprint: fp, userAgent: navigator.userAgent };
    if (mode === "signup") { payload.displayName = displayName; payload.country = country; }
    const r = await fetch(path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) { setMsg(d.error ?? "Something went wrong."); return; }
    setUser(d.user); setPoints(d.points);
    localStorage.setItem("blaze_user", JSON.stringify(d.user));
    if (d.accessToken) localStorage.setItem("blaze_token", d.accessToken);
  }

  function logout() {
    localStorage.removeItem("blaze_user");
    localStorage.removeItem("blaze_token");
    setUser(null); setPassword(""); setMsg("");
  }

  return (
    <main style={{ maxWidth: 480, margin: "0 auto", padding: "32px 20px 64px" }}>
      <div style={{ fontSize: 26, fontWeight: 800 }}>🔥 BLAZE</div>
      <h1 style={{ fontSize: 30, margin: "14px 0 6px" }}>{user ? "Your account" : mode === "signup" ? "Create your account" : "Welcome back"}</h1>
      <p style={{ color: "#d6d3d1", marginTop: 0 }}>
        {user ? "Your games, points and tournament progress — all in one place." : "Sign up or log in with your email and a password — no codes, no waiting."}
      </p>

      {msg && <div style={{ background: "#292524", border: "1px solid #44403c", borderRadius: 10, padding: "10px 14px", margin: "14px 0" }}>{msg}</div>}

      {!user && (
        <div>
          <div style={{ display: "flex", gap: 10, marginBottom: 18 }}>
            <button style={tabBtn(mode === "signup")} onClick={() => { setMode("signup"); setMsg(""); }}>Sign up</button>
            <button style={tabBtn(mode === "login")} onClick={() => { setMode("login"); setMsg(""); }}>Log in</button>
          </div>
          {mode === "signup" && (
            <>
              <input style={input} placeholder="Display name" value={displayName} onChange={e => setDisplayName(e.target.value)} />
              <select style={input} value={country} onChange={e => setCountry(e.target.value)}>
                {COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </>
          )}
          <input style={input} placeholder="Email address" type="email" value={email} onChange={e => setEmail(e.target.value)} />
          <input style={input} placeholder={mode === "signup" ? "Create a password (6+ characters)" : "Your password"} type="password" value={password} onChange={e => setPassword(e.target.value)} />
          <button style={btn} disabled={busy || !email || password.length < 6} onClick={submit}>
            {busy ? "Please wait…" : mode === "signup" ? "Create my account" : "Log in"}
          </button>
          <p style={{ color: "#a8a29e", fontSize: 13 }}>
            One account per person and per device. Fair-play checks keep Blaze honest for everyone.
          </p>
        </div>
      )}

      {user && (
        <div>
          <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 16, padding: 20 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <div style={{ width: 52, height: 52, borderRadius: "50%", background: "linear-gradient(135deg,#f97316,#f59e0b)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, fontWeight: 800, color: "#1c0a00" }}>
                {(user.displayName || user.email || "B").slice(0, 1).toUpperCase()}
              </div>
              <div>
                <div style={{ fontWeight: 800, fontSize: 19 }}>{user.displayName || "Blaze player"}</div>
                <div style={{ color: "#d6d3d1", fontSize: 14 }}>{user.email}</div>
                <div style={{ color: "#d6d3d1", fontSize: 14 }}>{user.country ?? ""} · <span style={{ color: "#4ade80" }}>✓ Signed in</span></div>
              </div>
            </div>
            {user.flagged && <div style={{ color: "#f87171", marginTop: 8 }}>This account is flagged for review.</div>}
            <div style={{ display: "flex", gap: 12, marginTop: 18 }}>
              <div style={{ flex: 1, background: "#0c0a09", borderRadius: 12, padding: 14, textAlign: "center" }}>
                <div style={{ fontSize: 26, fontWeight: 800, color: "#fb923c" }}>{points.available}</div>
                <div style={{ color: "#a8a29e", fontSize: 13 }}>Available points</div>
                <div style={{ color: "#d6d3d1", fontSize: 12, marginTop: 4 }}>
                  ≈ {(points.available * 0.0005).toFixed(3)} USDT · {Math.round(points.available * 3.072).toLocaleString()} MB
                </div>
              </div>
              <div style={{ flex: 1, background: "#0c0a09", borderRadius: 12, padding: 14, textAlign: "center" }}>
                <div style={{ fontSize: 26, fontWeight: 800 }}>{points.pending}</div>
                <div style={{ color: "#a8a29e", fontSize: 13 }}>Pending points</div>
                <div style={{ color: "#d6d3d1", fontSize: 12, marginTop: 4 }}>Clear after the safety hold</div>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 12 }}>Device: {fp.slice(0, 14)}… · 1 account per device</div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 16 }}>
            {[
              ["/hub", "🎮", "Play games"],
              ["/wallet", "👛", "My wallet"],
              ["/tournament", "🏆", "Tournament"],
              ["/payouts", "💸", "Payouts"],
            ].map(([href, icon, label]) => (
              <a key={href} href={href} style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "16px", textDecoration: "none", color: "#fafaf9" }}>
                <div style={{ fontSize: 22 }}>{icon}</div>
                <div style={{ fontWeight: 800, marginTop: 6 }}>{label}</div>
              </a>
            ))}
          </div>

          <h2 style={{ fontSize: 19, margin: "26px 0 10px" }}>Games</h2>
          <div style={{ display: "grid", gap: 10 }}>
            {[
              ["/games/stroop-rush", "⚡", "Stroop Rush", "Pick the colour, not the word — 60s reaction battle"],
              ["/games/pattern-recall", "🧠", "Pattern Recall", "Repeat the growing sequence from memory"],
              ["/games/perfect-timing", "🎯", "Perfect Timing", "One tap — stop it in the perfect zone"],
            ].map(([href, icon, name, desc]) => (
              <div key={href} style={{ display: "flex", alignItems: "center", gap: 12, background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "13px 14px" }}>
                <div style={{ fontSize: 24 }}>{icon}</div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 800 }}>{name}</div>
                  <div style={{ color: "#a8a29e", fontSize: 13 }}>{desc}</div>
                </div>
                <a href={href} style={{ background: "#f97316", color: "#1c0a00", fontWeight: 800, padding: "9px 16px", borderRadius: 10, textDecoration: "none" }}>Play</a>
              </div>
            ))}
          </div>

          <div style={{ marginTop: 18, borderRadius: 16, padding: 18, background: "linear-gradient(135deg,#431407,#1c0a00)", border: "1px solid #7c2d12" }}>
            <div style={{ fontWeight: 800, fontSize: 17 }}>🏆 Weekly Tournament</div>
            <p style={{ color: "#fed7aa", margin: "6px 0 12px" }}>Top 20 players split USDT prizes every week. Every game score counts.</p>
            <a href="/tournament" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>View leaderboard →</a>
          </div>

          <button onClick={logout} style={{ width: "100%", marginTop: 18, padding: "12px", borderRadius: 10, background: "none", border: "1px solid #44403c", color: "#fafaf9", cursor: "pointer", fontWeight: 700 }}>Log out</button>
        </div>
      )}
    </main>
  );
}
