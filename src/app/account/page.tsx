"use client";
import { useEffect, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import VerifyEmailBanner from "@/components/VerifyEmailBanner";
import DailyRewards from "@/components/DailyRewards";
import { GAME_CARDS, CHIP_EMOJI } from "@/lib/game-cards";

const COUNTRIES = [
  "Nigeria","Ghana","Kenya","South Africa","United States","United Kingdom",
  "Canada","India","Pakistan","Bangladesh","Philippines","Indonesia",
  "Egypt","Morocco","Algeria","Angola","Ethiopia","Uganda","Tanzania",
  "Cameroon","Senegal","Ivory Coast","Zambia","Zimbabwe","Mozambique",
  "Brazil","Mexico","Germany","France","Spain","Italy","Netherlands",
  "United Arab Emirates","Saudi Arabia","Turkey","Australia","Other",
];

type BlazeUser = { id: string; email: string; displayName: string | null; country: string | null; flagged?: boolean; emailVerified?: boolean };
type Points = { pending: number; available: number };
type Tokens = { pending: number; converted: number };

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
  width: "100%", padding: "12px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,.45)",
  background: "rgba(255,255,255,.15)", color: "#ffffff", fontSize: 16, marginBottom: 12,
};
const btn: React.CSSProperties = {
  width: "100%", padding: "13px 14px", borderRadius: 10, border: "none", cursor: "pointer",
  background: "linear-gradient(90deg,#f97316,#f59e0b)", color: "#1c0a00", fontSize: 16, fontWeight: 800,
};
const tabBtn = (active: boolean): React.CSSProperties => ({
  flex: 1, padding: "11px", borderRadius: 10, cursor: "pointer", fontWeight: 800, fontSize: 15,
  border: "1px solid rgba(255,255,255,.4)",
  background: active ? "linear-gradient(90deg,#f97316,#f59e0b)" : "rgba(255,255,255,.14)",
  color: active ? "#1c0a00" : "#ffffff",
});

// Cloudflare Turnstile (Security Review H1 integration point):
// renders only when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set; until
// Emmanuel adds the keys this is inert and sign-up works as before.
// The register route verifies the token server-side once
// TURNSTILE_SECRET_KEY is configured.
function TurnstileWidget({ onToken }: { onToken: (t: string) => void }) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!siteKey || !ref.current) return;
    let cancelled = false;
    const render = () => {
      const w = window as unknown as { turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => void } };
      if (!cancelled && w.turnstile && ref.current) w.turnstile.render(ref.current, { sitekey: siteKey, callback: onToken });
    };
    if ((window as unknown as { turnstile?: unknown }).turnstile) { render(); return; }
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    script.async = true;
    script.onload = render;
    document.head.appendChild(script);
    return () => { cancelled = true; };
  }, [siteKey, onToken]);
  if (!siteKey) return null;
  return <div ref={ref} style={{ marginBottom: 12 }} />;
}

export default function AccountPage() {
  const [user, setUser] = useState<BlazeUser | null>(null);
  const [points, setPoints] = useState<Points>({ pending: 0, available: 0 });
  const [tokens, setTokens] = useState<Tokens>({ pending: 0, converted: 0 });
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [country, setCountry] = useState("Nigeria");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [fp, setFp] = useState("");
  const [checking, setChecking] = useState(true);
  const [chip, setChip] = useState("All games");
  const [verifyEmail, setVerifyEmail] = useState("");
  const [tsToken, setTsToken] = useState("");
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent" | "wait">("idle");

  useEffect(() => {
    setFp(fingerprint());
    const raw = localStorage.getItem("blaze_user");
    const token = localStorage.getItem("blaze_token") ?? "";
    if (raw && !token) {
      // Session from before token-based sign-in: it cannot be verified or
      // refreshed by the server, so ask for a fresh login.
      localStorage.removeItem("blaze_user");
      setMsg("Please log in again to sync your points.");
      setChecking(false);
      return;
    }
    if (token) {
      // A token exists: stay in the checking/loading state until a fresh
      // /api/auth/me response resolves — the server is the source of truth,
      // never localStorage and never the HTTP cache. Only then do we show
      // the lobby (success) or the sign-in form (401 / no user).
      fetch(`/api/auth/me`, { cache: "no-store", headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).then(d => {
        if (d.user) { setUser(d.user); if (d.points) setPoints(d.points); if (d.tokens) setTokens(d.tokens); localStorage.setItem("blaze_user", JSON.stringify(d.user)); }
        else { localStorage.removeItem("blaze_user"); localStorage.removeItem("blaze_token"); setUser(null); setPoints({ pending: 0, available: 0 }); setTokens({ pending: 0, converted: 0 }); }
        setChecking(false);
      }).catch(() => { setChecking(false); setMsg("Couldn\'t verify your session — check your connection and refresh."); });
      return;
    }
    // No token at all: signed out — show sign-in immediately.
    setChecking(false);
  }, []);

  async function submit() {
    setBusy(true); setMsg(""); setVerifyEmail(""); setResendState("idle");
    const path = mode === "signup" ? "/api/auth/register" : "/api/auth/login";
    const payload: Record<string, string> = { email, password, fingerprint: fp, userAgent: navigator.userAgent };
    if (mode === "signup") { payload.displayName = displayName; payload.country = country; if (tsToken) payload.turnstileToken = tsToken; }
    const r = await fetch(path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) {
      setMsg(d.error ?? "Something went wrong.");
      return;
    }
    if (d.verificationRequired && !d.accessToken) {
      // Signed up, but the confirmation email comes first: no
      // session until the link is clicked. Say so plainly and
      // offer a resend, instead of dropping the player into a
      // lobby they cannot reach yet.
      setVerifyEmail(email);
      setMsg(`Account created — almost there. We sent a confirmation link to ${email}. Click it to verify your email, then log in.`);
      return;
    }
    setUser(d.user); setPoints(d.points); if (d.tokens) setTokens(d.tokens);
    localStorage.setItem("blaze_user", JSON.stringify(d.user));
    if (d.accessToken) localStorage.setItem("blaze_token", d.accessToken);
  }

  async function resendConfirmation() {
    if (resendState === "sending" || resendState === "sent") return;
    setResendState("sending");
    const r = await fetch("/api/auth/resend-confirmation", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: verifyEmail }),
    }).catch(() => null);
    if (r && r.status === 429) { setResendState("wait"); return; }
    setResendState(r && r.ok ? "sent" : "idle");
  }

  function logout() {
    localStorage.removeItem("blaze_user");
    localStorage.removeItem("blaze_token");
    setUser(null); setPassword(""); setMsg(""); setTokens({ pending: 0, converted: 0 }); setPoints({ pending: 0, available: 0 });
  }

  if (checking) {
    return (
      <main style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 18, background: "linear-gradient(180deg,#2D1B69 0%,#5B21B6 48%,#86198F 100%)", color: "#fafaf9" }}>
        <style>{`@keyframes blaze-spin{to{transform:rotate(360deg)}}`}</style>
        <div style={{ fontSize: 30, fontWeight: 800 }}>🔥 BLAZE</div>
        <div style={{ width: 44, height: 44, borderRadius: "50%", border: "4px solid rgba(255,255,255,.25)", borderTopColor: "#F59E0B", animation: "blaze-spin 0.8s linear infinite" }} />
        <div style={{ color: "#EDE9FE", fontSize: 14, fontWeight: 600 }}>Loading your lobby…</div>
      </main>
    );
  }

  const shownGames = GAME_CARDS.filter(g => chip === "All games" || g.cat === chip);
  const renderGameCard = (g: (typeof GAME_CARDS)[number]) => (
            <a key={g.href} href={g.href} style={{ textDecoration: "none", color: "#fafaf9", borderRadius: 18, overflow: "hidden", background: "linear-gradient(170deg,#4338CA,#6D28D9)", border: "1px solid rgba(255,255,255,.35)", display: "block" }}>
              <div className="game-art" style={{ background: g.grad, position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
                {"artSvg" in g && g.artSvg ? (
                  <span aria-hidden="true" style={{ position: "absolute", inset: 0, display: "block" }} dangerouslySetInnerHTML={{ __html: g.artSvg }} />
                ) : (
                  <span style={{ fontSize: 52, filter: "drop-shadow(0 6px 10px rgba(0,0,0,.45))" }}>{g.art}</span>
                )}
                <span style={{ position: "absolute", top: 8, left: 8, background: "rgba(0,0,0,.45)", color: "#fff", fontSize: 10, fontWeight: 900, padding: "3px 8px", borderRadius: 999 }}>{g.badge}</span>
                <span style={{ position: "absolute", bottom: 8, right: 8, background: "#fafaf9", color: "#111", fontSize: 11, fontWeight: 900, padding: "4px 10px", borderRadius: 999 }}>{"soon" in g && g.soon ? "🔜 SOON" : "▶ PLAY"}</span>
              </div>
              <div style={{ padding: "10px 12px 12px" }}>
                <div style={{ fontWeight: 800, fontSize: 15.5 }}>{g.name}</div>
                <div style={{ color: "#C7D2FE", fontSize: 11.5, fontWeight: 700, letterSpacing: .4 }}>{g.tag}</div>
                <div style={{ color: "#E0E7FF", fontSize: 12, marginTop: 3 }}>{"sub" in g && g.sub ? g.sub : "Earn tokens every game"}</div>
              </div>
            </a>
  );

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:28px 0 48px}
        .games-grid{display:grid;grid-template-rows:repeat(1,auto);grid-auto-flow:column;grid-auto-columns:min(44vw,168px);gap:12px;overflow-x:auto;overflow-y:hidden;padding-bottom:10px;scroll-snap-type:x mandatory;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
        .games-grid>a{scroll-snap-align:start}
        .game-art{height:104px}
        .hero-title{font-size:24px;font-weight:900;line-height:1.15;margin-top:10px;max-width:240px}
        .hero-sub{max-width:250px}
        .auth-wrap{max-width:440px;margin:0 auto}
        body{background-color:#2D1B69;background-image:linear-gradient(180deg,#2D1B69 0%,#5B21B6 48%,#86198F 100%);background-attachment:fixed}
        :focus-visible{outline:3px solid #FDE68A;outline-offset:2px;border-radius:6px}
        input::placeholder{color:#DDD6FE}
        select option{color:#1E1B4B}
        @media (min-width:900px){
          .shell{width:min(1140px,94vw);padding-top:36px}
          .games-grid{grid-auto-columns:252px;gap:16px}
          .game-art{height:150px}
          .hero-title{font-size:42px;max-width:520px}
          .hero-sub{max-width:430px;font-size:16px}
          .bottom-nav{left:50% !important;right:auto !important;transform:translateX(-50%);width:660px;border:1px solid rgba(255,255,255,.35);border-bottom:none;border-radius:20px 20px 0 0}
        }
      `}</style>
      {!user && (
        <>
          <div style={{ fontSize: 26, fontWeight: 800 }}>🔥 BLAZE</div>
          <h1 style={{ fontSize: 30, margin: "14px 0 6px" }}>{mode === "signup" ? "Create your account" : "Welcome back"}</h1>
          <p style={{ color: "#EDE9FE", marginTop: 0 }}>
            Sign up or log in with your email and a password — we'll email you a confirmation link to verify it's really you.
          </p>
        </>
      )}

      {msg && <div style={{ background: "rgba(219,39,119,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 10, padding: "10px 14px", margin: "14px 0" }}>{msg}</div>}
      {verifyEmail && (
        <div style={{ margin: "0 0 14px" }}>
          <button type="button" onClick={resendConfirmation} disabled={resendState === "sending" || resendState === "sent"} style={{ background: "rgba(255,255,255,.16)", color: "#fff", border: "1px solid rgba(255,255,255,.45)", borderRadius: 10, padding: "10px 14px", fontWeight: 800, fontSize: 13.5, cursor: "pointer", fontFamily: "inherit", minHeight: 40 }}>
            {resendState === "sent" ? "✓ Confirmation link sent" : resendState === "sending" ? "Sending…" : resendState === "wait" ? "Wait a minute, then retry" : "Resend confirmation email"}
          </button>
        </div>
      )}

      {!user && (
        <div className="auth-wrap">
          <div style={{ display: "flex", gap: 10, marginBottom: 18 }}>
            <button style={tabBtn(mode === "signup")} onClick={() => { setMode("signup"); setMsg(""); }}>Sign up</button>
            <button style={tabBtn(mode === "login")} onClick={() => { setMode("login"); setMsg(""); }}>Log in</button>
          </div>
          {mode === "signup" && (
            <>
              <input style={input} placeholder="Display name" aria-label="Display name" autoComplete="nickname" value={displayName} onChange={e => setDisplayName(e.target.value)} />
              <select style={input} aria-label="Country" autoComplete="country-name" value={country} onChange={e => setCountry(e.target.value)}>
                {COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </>
          )}
          <input style={input} placeholder="Email address" aria-label="Email address" autoComplete="email" type="email" value={email} onChange={e => setEmail(e.target.value)} />
          <input style={input} placeholder={mode === "signup" ? "Create a password (8+ characters)" : "Your password"} aria-label="Password" autoComplete={mode === "signup" ? "new-password" : "current-password"} type="password" value={password} onChange={e => setPassword(e.target.value)} />
          {mode === "login" && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, margin: "-4px 0 12px", flexWrap: "wrap" }}>
              <button type="button" onClick={() => { if (email) { setVerifyEmail(email); setMsg(""); } else { setMsg("Enter your email above first, then resend the confirmation link."); } }} style={{ background: "none", border: "none", padding: 0, color: "#FDE68A", fontWeight: 700, fontSize: 13.5, cursor: "pointer", fontFamily: "inherit", textDecoration: "underline" }}>
                Resend confirmation email
              </button>
              <a href="/forgot-password" style={{ color: "#FDE68A", fontWeight: 700, fontSize: 13.5, textDecoration: "none" }}>Forgot password?</a>
            </div>
          )}
          {mode === "signup" && <TurnstileWidget onToken={setTsToken} />}
          <button style={btn} disabled={busy || !email || (mode === "signup" ? password.length < 8 : password.length < 1)} onClick={submit}>
            {busy ? "Please wait…" : mode === "signup" ? "Create my account" : "Log in"}
          </button>
          {mode === "login" && (
            <p style={{ color: "#DDD6FE", fontSize: 13 }}>
              Just signed up? You must click the confirmation link in your email before your first log in — the link signs you in.
            </p>
          )}
          <p style={{ color: "#DDD6FE", fontSize: 13 }}>
            One account per person and per device. Fair-play checks keep Blaze honest for everyone.
          </p>
        </div>
      )}

      {user && (
        <div style={{ paddingBottom: 92 }}>
          {/* Top bar */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
            <div style={{ fontSize: 22, fontWeight: 800 }}>🔥 BLAZE</div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <a href="/wallet" style={{ display: "flex", alignItems: "center", gap: 7, background: "linear-gradient(90deg,#7C3AED,#DB2777)", border: "1px solid rgba(255,255,255,.55)", borderRadius: 999, padding: "7px 8px 7px 13px", color: "#fafaf9", textDecoration: "none" }}>
                <span style={{ fontWeight: 800, color: "#FDE68A" }}>{points.available} pts</span>
                <span style={{ background: "#22c55e", color: "#052e12", fontWeight: 900, borderRadius: "50%", width: 22, height: 22, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 15 }}>+</span>
              </a>
              <div style={{ width: 38, height: 38, borderRadius: "50%", background: "linear-gradient(135deg,#f97316,#db2777)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, color: "#fff", border: "2px solid #f59e0b" }}>
                {(user.displayName || user.email || "B").slice(0, 1).toUpperCase()}
              </div>
            </div>
          </div>

          {/* Profile line */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div style={{ color: "#EDE9FE", fontSize: 14 }}>
              Hey, <b style={{ color: "#ffffff" }}>{user.displayName || "Player"}</b> · {user.country ?? ""} · <span style={{ color: "#4ade80" }}>✓ Signed in</span>
              {user.flagged && <span style={{ color: "#f87171" }}> · Flagged for review</span>}
            </div>
            <button onClick={logout} style={{ background: "none", border: "none", color: "#DDD6FE", cursor: "pointer", fontWeight: 700, fontSize: 13 }}>Log out</button>
          </div>

          {/* Hero banner */}
          <div style={{ position: "relative", overflow: "hidden", borderRadius: 20, padding: "20px 18px 56px", background: "linear-gradient(120deg,#DB2777 0%,#DC2626 45%,#7C3AED 100%)" }}>
            <div style={{ position: "absolute", right: -30, top: -30, width: 150, height: 150, borderRadius: "50%", background: "rgba(255,255,255,.12)" }} />
            <div style={{ position: "absolute", right: 26, bottom: 34, fontSize: 74, transform: "rotate(8deg)" }}>🏆</div>
            <span style={{ background: "#FACC15", color: "#713F12", fontSize: 11, fontWeight: 900, padding: "3px 9px", borderRadius: 6, letterSpacing: 1 }}>● LIVE WEEKLY</span>
            <div className="hero-title">TOP 20 WIN USDT. EVERY WEEK.</div>
            <p className="hero-sub" style={{ color: "#ffe4e6", margin: "8px 0 14px", fontSize: 14 }}>Every game score climbs one leaderboard. Finish in the top 20 and get paid.</p>
            <a href="/tournament" style={{ background: "#fafaf9", color: "#7f1d1d", fontWeight: 900, padding: "10px 18px", borderRadius: 10, textDecoration: "none", fontSize: 14 }}>View leaderboard</a>
          </div>

          {/* Wallet card overlapping the hero */}
          <div style={{ margin: "-38px 10px 0", position: "relative", background: "linear-gradient(140deg,#0D9488,#065F46)", border: "1px solid rgba(255,255,255,.5)", borderRadius: 16, padding: "14px 16px", boxShadow: "0 14px 30px rgba(4,60,50,.55)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div style={{ flex: 1 }}>
              <div style={{ color: "#A7F3D0", fontSize: 12, fontWeight: 700 }}>AVAILABLE</div>
              <div style={{ fontSize: 21, fontWeight: 900, color: "#FDE68A" }}>{points.available} pts</div>
              <div style={{ color: "#ECFDF5", fontSize: 12 }}>≈ {(points.available * 0.0005).toFixed(3)} USDT · {Math.round(points.available * 1.854).toLocaleString()} MB</div>
            </div>
            <div style={{ width: 1, alignSelf: "stretch", background: "rgba(255,255,255,.35)" }} />
            <div style={{ flex: 1 }}>
              <div style={{ color: "#A7F3D0", fontSize: 12, fontWeight: 700 }}>PENDING</div>
              <div style={{ fontSize: 21, fontWeight: 900 }}>{points.pending} pts</div>
              <div style={{ color: "#ECFDF5", fontSize: 12 }}>Clear after the safety hold</div>
            </div>
            <a href="/wallet" style={{ background: "#ffffff", border: "1px solid #ffffff", color: "#065F46", borderRadius: 10, padding: "9px 12px", fontWeight: 800, textDecoration: "none", fontSize: 13 }}>Wallet →</a>
          </div>
          {tokens.pending > 0 && (
            <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,.35)", color: "#FDE68A", fontSize: 12.5, fontWeight: 700 }}>🪙 {tokens.pending} tokens awaiting conversion</div>
          )}
          </div>

          {user.emailVerified === false && (
            <div style={{ margin: "16px 10px 0" }}>
              <VerifyEmailBanner email={user.email} />
            </div>
          )}

          {/* Daily rewards — streaks & missions (Part 20 component) */}
          <div style={{ marginTop: 16 }}>
            <DailyRewards />
          </div>

          {/* Category chips */}
          <div style={{ display: "flex", gap: 8, marginTop: 20, overflowX: "auto", paddingBottom: 4 }} role="group" aria-label="Filter games by category">
            {["All games", ...Array.from(new Set(GAME_CARDS.map(g => g.cat)))].map((c) => (
              <button key={c} onClick={() => setChip(c)} aria-pressed={chip === c} style={{ whiteSpace: "nowrap", padding: "8px 14px", borderRadius: 999, fontSize: 13.5, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", background: chip === c ? "#f97316" : "rgba(255,255,255,.16)", color: chip === c ? "#1c0a00" : "#ffffff", border: "1px solid rgba(255,255,255,.35)" }}>{CHIP_EMOJI[c] ?? "🎮"} {c}</button>
            ))}
          </div>

          {/* Games grid */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "16px 0 10px" }}>
            <h2 style={{ fontSize: 18, margin: 0 }}>Hot games</h2>
            <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ color: "#DDD6FE", fontSize: 12.5, fontWeight: 700 }} aria-hidden="true">Swipe →</span>
              <a href="/games" style={{ color: "#FCD34D", fontSize: 13.5, fontWeight: 800, textDecoration: "none" }}>All →</a>
            </span>
          </div>
          <div className="games-grid">
            {shownGames.filter((_, i) => i % 2 === 0).map(renderGameCard)}
          </div>

          {/* Mid ad band — 3 of the 6 mid units sit between the two game rows (Emmanuel, 3 Dec 2026) */}
          <AdSlot placement="mid" count={3} />

          <div className="games-grid">
            {shownGames.filter((_, i) => i % 2 === 1).map(renderGameCard)}
          </div>
          {/* Mid ad stack — the remaining 3 of the 6 mid units, below the games rows (split ordered by Emmanuel, 3 Dec 2026) */}
          <AdSlot placement="mid" count={3} />
          {/* Convert banner */}
          <a href="/payouts" style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 16, borderRadius: 18, padding: "16px", background: "linear-gradient(120deg,#059669,#16A34A)", border: "1px solid #6EE7B7", textDecoration: "none", color: "#fafaf9" }}>
            <span style={{ fontSize: 34 }}>💸</span>
            <span style={{ flex: 1 }}>
              <span style={{ display: "block", fontWeight: 900, fontSize: 16 }}>Convert points → data or USDT</span>
              <span style={{ color: "#ECFDF5", fontSize: 13 }}>1,000 pts = 0.5 USDT = 1,854 MB</span>
            </span>
            <span style={{ fontWeight: 900, fontSize: 18 }}>→</span>
          </a>

          <div style={{ color: "#DDD6FE", fontSize: 11.5, textAlign: "center", marginTop: 16 }}>Device {fp.slice(0, 14)}… · 1 account per device · Fair play enforced</div>

          {/* Bottom ad stack — 6 units (redistribution, Emmanuel, 2 Dec 2026) */}
          <AdSlot placement="bottom" />

          {/* Bottom nav */}
          <nav className="bottom-nav" style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(46,16,101,.97)", borderTop: "1px solid rgba(255,255,255,.3)", display: "flex", justifyContent: "space-around", padding: "8px 4px 12px", zIndex: 50 }}>
            {[
              ["/", "🏠", "Home", false],
              ["/hub", "🎮", "Games", true],
              ["/wallet", "👛", "Wallet", false],
              ["/tournament", "🏆", "Ranks", false],
              ["/profile", "👤", "Profile", false],
            ].map(([href, icon, label, active]) => (
              <a key={label as string} href={href as string} style={{ textDecoration: "none", textAlign: "center", color: active ? "#FBBF24" : "#DDD6FE", fontSize: 11, fontWeight: 800, minWidth: 56 }}>
                <div style={{ fontSize: 21 }}>{icon}</div>{label}
              </a>
            ))}
          </nav>
        </div>
      )}
    </main>
  );
}
