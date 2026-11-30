"use client";
import { useEffect, useState } from "react";
import AdSlot from "@/components/AdSlot";
import DailyRewards from "@/components/DailyRewards";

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

// Lobby game cards. Each card carries its primary category (cat); the
// filter chips above the grid are generated from these categories, so
// chips and cards can never drift apart.
const GAME_CARDS = [
  { cat: "Reaction", href: "/games/stroop-rush", art: "⚡", name: "Stroop Rush", tag: "REACTION · 60S", badge: "STREAK ×5", grad: "linear-gradient(140deg,#7c3aed,#db2777)" },
  { cat: "Memory", href: "/games/pattern-recall", art: "🧠", name: "Pattern Recall", tag: "MEMORY · LEVELS", badge: "ENDLESS", grad: "linear-gradient(140deg,#0f766e,#22c55e)" },
  { cat: "Precision", href: "/games/perfect-timing", art: "🎯", name: "Perfect Timing", tag: "PRECISION · 1 TAP", badge: "BONUS ×4", grad: "linear-gradient(140deg,#ea580c,#dc2626)" },
  { cat: "Arcade", href: "/games/bubble-shooter", art: "🫧", name: "Bubble Shooter", tag: "ARCADE · AIM & POP", badge: "NEW", grad: "linear-gradient(140deg,#2563eb,#06b6d4,#ec4899)" },
  { cat: "Arcade", href: "/games/bubble-blast", art: "🔮", name: "Bubble Blast", tag: "ARCADE · MARBLE CHAIN", badge: "NEW", grad: "linear-gradient(140deg,#7c3aed,#ec4899,#f59e0b)", sub: "Stop the marble chain · Match 3+ to pop" },
  { cat: "Logic", href: "/games/minesweeper", art: "💣", name: "Minesweeper", tag: "LOGIC · DODGE & CLEAR", badge: "NEW", grad: "linear-gradient(140deg,#334155,#ef4444)" },
  { cat: "Action", href: "/games/fruit-slash", art: "🍉", name: "Fruit Slash", tag: "ACTION · SLICE & COMBO", badge: "NEW", grad: "linear-gradient(140deg,#16a34a,#f97316)" },
  { cat: "Arcade", href: "/games/maze-chase", art: "👾", name: "Maze Chase", tag: "ARCADE · MAZE RUN", badge: "NEW", grad: "linear-gradient(140deg,#312e81,#7c3aed,#eab308)" },
  { cat: "Arithmetic", href: "/games/math-sprint", art: "➗", name: "Math Sprint", tag: "ARITHMETIC · SPEED", badge: "NEW", grad: "linear-gradient(140deg,#2563eb,#7c3aed)" },
  { cat: "Spot It", href: "/games/odd-one-out", art: "🔍", name: "Odd One Out", tag: "SPOT IT · FOCUS", badge: "NEW", grad: "linear-gradient(140deg,#0d9488,#84cc16)" },
  { cat: "Classic", href: "/games/snake", art: "🐍", name: "Snake", tag: "CLASSIC · SURVIVAL", badge: "NEW", grad: "linear-gradient(140deg,#14532d,#84cc16)" },
  { cat: "Quiz", href: "/games/trivia-quiz", art: "❓", name: "Trivia Quiz", tag: "QUIZ · KNOWLEDGE", badge: "NEW", grad: "linear-gradient(140deg,#9333ea,#0891b2)" },
  { cat: "Tournament", href: "/tournament", art: "🏆", name: "Tournament", tag: "WEEKLY · TOP 20", badge: "USDT PRIZES", grad: "linear-gradient(140deg,#b45309,#eab308)" },
  { cat: "Staking", href: "/games/crash", art: "🚀", name: "Crash", tag: "STAKING · MULTIPLIER", badge: "LIVE", grad: "linear-gradient(140deg,#dc2626,#f97316)", sub: "Stake points · Cash out in time" },
  { cat: "Staking", href: "/games/dice", art: "🎲", name: "Dice", tag: "STAKING · ROLL OVER", badge: "COMING SOON", grad: "linear-gradient(140deg,#b91c1c,#f97316)", sub: "Stake points · roll over to win", soon: true },
  { cat: "Staking", href: "/games/plinko", art: "🎯", name: "Plinko", tag: "STAKING · DROP & BOUNCE", badge: "COMING SOON", grad: "linear-gradient(140deg,#db2777,#9333ea)", sub: "Stake points · drop and bounce to win", soon: true },
  { cat: "Staking", href: "/games/wheel", art: "🎡", name: "Wheel", tag: "STAKING · SPIN", badge: "COMING SOON", grad: "linear-gradient(140deg,#d97706,#fde047)", sub: "Stake points · spin to win", soon: true },
  { cat: "Staking", href: "/games/limbo", art: "🚀", name: "Limbo", tag: "STAKING · MULTIPLIER", badge: "LIVE", grad: "linear-gradient(140deg,#6d28d9,#2563eb)", sub: "Stake points · beat the multiplier" },
  { cat: "Staking", href: "/games/coin-flip", art: "🪙", name: "Coin Flip", tag: "STAKING · HEADS OR TAILS", badge: "LIVE", grad: "linear-gradient(140deg,#065f46,#2dd4bf)", sub: "Stake points · heads or tails" },
  { cat: "Staking", href: "/games/hi-lo", art: "🃏", name: "Hi-Lo", tag: "STAKING · HIGHER OR LOWER", badge: "COMING SOON", grad: "linear-gradient(140deg,#3730a3,#06b6d4)", sub: "Stake points · higher or lower", soon: true },
  { cat: "Staking", href: "/games/mines", art: "💎", name: "Mines", tag: "STAKING · TILE PICK", badge: "LIVE", grad: "linear-gradient(140deg,#1e293b,#7c3aed)", sub: "Pick tiles, dodge the mines · Cash out anytime" },
  { cat: "Staking", href: "/games/keno", art: "🎱", name: "Keno", tag: "STAKING · NUMBER DRAW", badge: "LIVE", grad: "linear-gradient(140deg,#1d4ed8,#06b6d4)", sub: "Pick numbers, match the draw" },
];

const CHIP_EMOJI: Record<string, string> = {
  "All games": "🔥", Reaction: "⚡", Memory: "🧠", Precision: "🎯", Arcade: "🕹️",
  Logic: "🧩", Action: "💥", Arithmetic: "➗", "Spot It": "🔍", Classic: "🎲",
  Quiz: "❓", Tournament: "🏆", Staking: "🚀",
};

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
    setUser(d.user); setPoints(d.points); if (d.tokens) setTokens(d.tokens);
    localStorage.setItem("blaze_user", JSON.stringify(d.user));
    if (d.accessToken) localStorage.setItem("blaze_token", d.accessToken);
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

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:28px 0 48px}
        .games-grid{display:grid;grid-template-rows:repeat(2,auto);grid-auto-flow:column;grid-auto-columns:min(44vw,168px);gap:12px;overflow-x:auto;overflow-y:hidden;padding-bottom:10px;scroll-snap-type:x mandatory;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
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
            Sign up or log in with your email and a password — no codes, no waiting.
          </p>
        </>
      )}

      {msg && <div style={{ background: "rgba(219,39,119,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 10, padding: "10px 14px", margin: "14px 0" }}>{msg}</div>}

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
          <input style={input} placeholder={mode === "signup" ? "Create a password (6+ characters)" : "Your password"} aria-label="Password" autoComplete={mode === "signup" ? "new-password" : "current-password"} type="password" value={password} onChange={e => setPassword(e.target.value)} />
          {mode === "login" && (
            <div style={{ textAlign: "right", margin: "-4px 0 12px" }}>
              <a href="/forgot-password" style={{ color: "#FDE68A", fontWeight: 700, fontSize: 13.5, textDecoration: "none" }}>Forgot password?</a>
            </div>
          )}
          <button style={btn} disabled={busy || !email || password.length < 6} onClick={submit}>
            {busy ? "Please wait…" : mode === "signup" ? "Create my account" : "Log in"}
          </button>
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
              <a href="/hub" style={{ color: "#FCD34D", fontSize: 13.5, fontWeight: 800, textDecoration: "none" }}>All →</a>
            </span>
          </div>
          <div className="games-grid">
            {GAME_CARDS.filter(g => chip === "All games" || g.cat === chip).map(g => (
              <a key={g.href} href={g.href} style={{ textDecoration: "none", color: "#fafaf9", borderRadius: 18, overflow: "hidden", background: "linear-gradient(170deg,#4338CA,#6D28D9)", border: "1px solid rgba(255,255,255,.35)", display: "block" }}>
                <div className="game-art" style={{ background: g.grad, position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <span style={{ fontSize: 52, filter: "drop-shadow(0 6px 10px rgba(0,0,0,.45))" }}>{g.art}</span>
                  <span style={{ position: "absolute", top: 8, left: 8, background: "rgba(0,0,0,.45)", color: "#fff", fontSize: 10, fontWeight: 900, padding: "3px 8px", borderRadius: 999 }}>{g.badge}</span>
                  <span style={{ position: "absolute", bottom: 8, right: 8, background: "#fafaf9", color: "#111", fontSize: 11, fontWeight: 900, padding: "4px 10px", borderRadius: 999 }}>{"soon" in g && g.soon ? "🔜 SOON" : "▶ PLAY"}</span>
                </div>
                <div style={{ padding: "10px 12px 12px" }}>
                  <div style={{ fontWeight: 800, fontSize: 15.5 }}>{g.name}</div>
                  <div style={{ color: "#C7D2FE", fontSize: 11.5, fontWeight: 700, letterSpacing: .4 }}>{g.tag}</div>
                  <div style={{ color: "#E0E7FF", fontSize: 12, marginTop: 3 }}>{"sub" in g && g.sub ? g.sub : "Earn tokens every game"}</div>
                </div>
              </a>
            ))}
          </div>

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

          {/* Ad slot — bottom of the lobby only (Emmanuel, 26 Nov 2026) */}
          <AdSlot placement="lobby" />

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
