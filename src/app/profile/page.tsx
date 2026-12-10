"use client";
import { useEffect, useState } from "react";
import PushToggle from "@/components/PushToggle";
import VerifyEmailBanner from "@/components/VerifyEmailBanner";

type BlazeUser = {
  id: string;
  email: string;
  displayName: string | null;
  country: string | null;
  flagged?: boolean;
  createdAt?: string | null;
  emailVerified?: boolean;
};

const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "12px 14px", marginBottom: 12,
  borderRadius: 10, border: "1px solid rgba(255,255,255,.45)",
  background: "rgba(255,255,255,.14)", color: "#fff", fontSize: 15, outline: "none",
};
const card: React.CSSProperties = {
  borderRadius: 16, padding: "18px 16px", marginBottom: 14,
  border: "1px solid rgba(255,255,255,.35)", color: "#fff",
};
const saveBtn: React.CSSProperties = {
  background: "linear-gradient(90deg,#F59E0B,#F97316)", color: "#fff", border: "none",
  padding: "11px 20px", borderRadius: 10, fontWeight: 800, fontSize: 14, cursor: "pointer",
};

function fmtDate(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export default function ProfilePage() {
  const [checking, setChecking] = useState(true);
  const [user, setUser] = useState<BlazeUser | null>(null);
  const [guestMsg, setGuestMsg] = useState("");

  const [name, setName] = useState("");
  const [nameBusy, setNameBusy] = useState(false);
  const [nameMsg, setNameMsg] = useState("");
  const [nameOk, setNameOk] = useState(false);

  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState("");
  const [pwOk, setPwOk] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem("blaze_token");
    if (!token) { setChecking(false); return; }
    fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.user) {
          setUser(d.user);
          setName(d.user.displayName ?? "");
          localStorage.setItem("blaze_user", JSON.stringify(d.user));
        } else {
          localStorage.removeItem("blaze_user");
          localStorage.removeItem("blaze_token");
          setGuestMsg("Your session has expired — please sign in again.");
        }
        setChecking(false);
      })
      .catch(() => { setGuestMsg("Couldn't verify your session — check your connection and refresh."); setChecking(false); });
  }, []);

  function signOut() {
    localStorage.removeItem("blaze_user");
    localStorage.removeItem("blaze_token");
    window.location.href = "/account";
  }

  async function saveName() {
    const token = localStorage.getItem("blaze_token");
    if (!token) { setNameOk(false); setNameMsg("Please sign in again."); return; }
    setNameBusy(true); setNameMsg(""); setNameOk(false);
    const r = await fetch("/api/auth/update-profile", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ displayName: name }),
    }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    setNameBusy(false);
    if (!r || !r.ok) { setNameMsg(d.error ?? "Something went wrong. Please try again."); return; }
    setUser(d.user);
    setName(d.user.displayName ?? "");
    localStorage.setItem("blaze_user", JSON.stringify(d.user));
    setNameOk(true); setNameMsg("Display name updated.");
  }

  async function changePassword() {
    const token = localStorage.getItem("blaze_token");
    if (!token) { setPwOk(false); setPwMsg("Please sign in again."); return; }
    if (newPw !== confirmPw) { setPwOk(false); setPwMsg("New passwords do not match."); return; }
    setPwBusy(true); setPwMsg(""); setPwOk(false);
    const r = await fetch("/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ currentPassword: currentPw, newPassword: newPw }),
    }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    setPwBusy(false);
    if (!r || !r.ok) { setPwMsg(d.error ?? "Something went wrong. Please try again."); return; }
    setCurrentPw(""); setNewPw(""); setConfirmPw("");
    if (d.sessionsRevoked) {
      // The server revoked every session (security rule) — this
      // one included. Say so, then sign out cleanly.
      setPwOk(true); setPwMsg("Password changed. For your security you've been signed out everywhere — please sign in with your new password.");
      setTimeout(signOut, 2200);
      return;
    }
    setPwOk(true); setPwMsg("Password changed. Use your new password next time you log in.");
  }

  if (checking) {
    return (
      <main style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 18, background: "linear-gradient(180deg,#2D1B69 0%,#5B21B6 48%,#86198F 100%)", color: "#fafaf9" }}>
        <style>{`@keyframes blaze-spin{to{transform:rotate(360deg)}}`}</style>
        <div style={{ fontSize: 30, fontWeight: 800 }}>🔥 BLAZE</div>
        <div style={{ width: 44, height: 44, borderRadius: "50%", border: "4px solid rgba(255,255,255,.25)", borderTopColor: "#F59E0B", animation: "blaze-spin 0.8s linear infinite" }} />
        <div style={{ color: "#EDE9FE", fontSize: 14, fontWeight: 600 }}>Loading your account…</div>
      </main>
    );
  }

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:28px 0 48px}
        body{background-color:#2D1B69;background-image:linear-gradient(180deg,#2D1B69 0%,#5B21B6 48%,#86198F 100%);background-attachment:fixed}
        :focus-visible{outline:3px solid #FDE68A;outline-offset:2px;border-radius:6px}
        input::placeholder{color:#DDD6FE}
        @media (min-width:900px){
          .shell{width:min(760px,94vw);padding-top:36px}
          .bottom-nav{left:50% !important;right:auto !important;transform:translateX(-50%);width:660px;border:1px solid rgba(255,255,255,.35);border-bottom:none;border-radius:20px 20px 0 0}
        }
      `}</style>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
        <div style={{ fontSize: 22, fontWeight: 800 }}>🔥 BLAZE</div>
        <a href="/account" style={{ color: "#DDD6FE", fontWeight: 700, fontSize: 13, textDecoration: "none" }}>← Games lobby</a>
      </div>
      <h1 style={{ fontSize: 28, margin: "10px 0 4px" }}>👤 My Account</h1>
      <p style={{ color: "#EDE9FE", marginTop: 0, fontSize: 14 }}>Your profile and security settings.</p>

      {!user && (
        <div style={{ ...card, background: "linear-gradient(135deg,#0F766E,#0EA5E9)", textAlign: "center", padding: "26px 18px" }}>
          <div style={{ fontSize: 34, marginBottom: 8 }}>🔐</div>
          <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 6 }}>Sign in to see your account</div>
          <p style={{ color: "#ECFDF5", fontSize: 13.5, margin: "0 0 16px" }}>
            {guestMsg || "Your profile and security settings live here once you're signed in."}
          </p>
          <a href="/account" style={{ background: "#fafaf9", color: "#134E4A", fontWeight: 900, padding: "11px 22px", borderRadius: 10, textDecoration: "none", fontSize: 14, display: "inline-block" }}>
            Sign in
          </a>
        </div>
      )}

      {user && (
        <div style={{ paddingBottom: 92 }}>
          {/* Profile card */}
          <div style={{ ...card, background: "linear-gradient(135deg,#0F766E,#0EA5E9)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 14 }}>
              <div style={{ width: 56, height: 56, borderRadius: "50%", background: "linear-gradient(135deg,#f97316,#db2777)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: 24, color: "#fff", border: "2px solid #f59e0b", flexShrink: 0 }}>
                {(user.displayName || user.email || "B").slice(0, 1).toUpperCase()}
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 900, fontSize: 19 }}>{user.displayName || "Player"}</div>
                <div style={{ color: "#ECFDF5", fontSize: 13, wordBreak: "break-all" }}>{user.email}</div>
                <div style={{ color: "#A7F3D0", fontSize: 12.5, fontWeight: 700 }}>✓ Signed in</div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 13, color: "#ECFDF5" }}>
              <span>🌍 {user.country ?? "—"}</span>
              <span>📅 Member since {fmtDate(user.createdAt)}</span>
              {user.flagged && <span style={{ color: "#FECACA", fontWeight: 700 }}>⚠️ Flagged for review</span>}
            </div>
          </div>

          {user.emailVerified === false && (
            <div style={{ marginBottom: 14 }}>
              <VerifyEmailBanner email={user.email} />
            </div>
          )}

          {/* Edit display name */}
          <div style={{ ...card, background: "linear-gradient(135deg,#6D28D9,#9333EA)" }}>
            <div style={{ fontWeight: 900, fontSize: 16, marginBottom: 4 }}>✏️ Display name</div>
            <p style={{ color: "#EDE9FE", fontSize: 13, margin: "0 0 12px" }}>This is the name other players see on leaderboards. 2–30 characters.</p>
            <input style={input} value={name} maxLength={30} aria-label="Display name" autoComplete="nickname" onChange={(e) => { setName(e.target.value); setNameMsg(""); setNameOk(false); }} placeholder="Your display name" />
            {nameMsg && (
              <div style={{ background: nameOk ? "rgba(22,163,74,.35)" : "rgba(219,39,119,.35)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 10, padding: "9px 12px", marginBottom: 12, fontSize: 13.5 }}>{nameMsg}</div>
            )}
            <button style={{ ...saveBtn, opacity: nameBusy || name.trim() === (user.displayName ?? "") ? 0.55 : 1 }} disabled={nameBusy || name.trim() === (user.displayName ?? "")} onClick={saveName}>
              {nameBusy ? "Saving…" : "Save name"}
            </button>
          </div>

          {/* Security */}
          <div style={{ ...card, background: "linear-gradient(135deg,#9D174D,#DB2777)" }}>
            <div style={{ fontWeight: 900, fontSize: 16, marginBottom: 4 }}>🔒 Security</div>
            <p style={{ color: "#FCE7F3", fontSize: 13, margin: "0 0 12px" }}>Change your password. You'll need your current one — new passwords must be at least 8 characters.</p>
            <input style={input} type="password" value={currentPw} onChange={(e) => { setCurrentPw(e.target.value); setPwMsg(""); setPwOk(false); }} placeholder="Current password" aria-label="Current password" autoComplete="current-password" />
            <input style={input} type="password" value={newPw} onChange={(e) => { setNewPw(e.target.value); setPwMsg(""); setPwOk(false); }} placeholder="New password (8+ characters)" aria-label="New password" autoComplete="new-password" />
            <input style={input} type="password" value={confirmPw} onChange={(e) => { setConfirmPw(e.target.value); setPwMsg(""); setPwOk(false); }} placeholder="Repeat new password" aria-label="Repeat new password" autoComplete="new-password" />
            {pwMsg && (
              <div style={{ background: pwOk ? "rgba(22,163,74,.35)" : "rgba(127,29,29,.45)", border: "1px solid rgba(255,255,255,.45)", borderRadius: 10, padding: "9px 12px", marginBottom: 12, fontSize: 13.5 }}>{pwMsg}</div>
            )}
            <button style={{ ...saveBtn, opacity: pwBusy || !currentPw || newPw.length < 8 || !confirmPw ? 0.55 : 1 }} disabled={pwBusy || !currentPw || newPw.length < 8 || !confirmPw} onClick={changePassword}>
              {pwBusy ? "Changing…" : "Change password"}
            </button>
          </div>

          {/* Push notifications (Part 21) — renders nothing until VAPID keys are set */}
          <PushToggle />

          {/* Quick links — BC.Game-style grouped tappable rows */}
          <div style={{ borderRadius: 16, marginBottom: 14, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.10)", overflow: "hidden" }}>
            {[
              ["/wallet", "👛", "#0EA5E9", "Wallet & history", "Points, tokens & activity"],
              ["/payouts", "💸", "#F59E0B", "Withdraw", "Data, naira or USDT"],
              ["/tournament", "🏆", "#A855F7", "Tournament", "Weekly top 20 leaderboard"],
              ["/account", "🎮", "#EC4899", "Games lobby", "All games"],
            ].map(([href, icon, color, label, sub], i) => (
              <a key={label} href={href} style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", color: "#fff", textDecoration: "none", borderTop: i === 0 ? "none" : "1px solid rgba(255,255,255,.18)" }}>
                <span style={{ width: 38, height: 38, borderRadius: "50%", background: color, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>{icon}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 800, fontSize: 14.5 }}>{label}</span>
                  <span style={{ display: "block", color: "#DDD6FE", fontSize: 12 }}>{sub}</span>
                </span>
                <span style={{ color: "#DDD6FE", fontSize: 20, fontWeight: 700 }}>›</span>
              </a>
            ))}
          </div>

          {/* Live Support — Emmanuel's support line on WhatsApp + Telegram */}
          <div style={{ borderRadius: 16, marginBottom: 14, border: "1px solid rgba(255,255,255,.35)", background: "rgba(255,255,255,.10)", overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px" }}>
              <span style={{ width: 38, height: 38, borderRadius: "50%", background: "#16A34A", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>🎧</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontWeight: 800, fontSize: 14.5 }}>Live Support</span>
                <span style={{ display: "block", color: "#DDD6FE", fontSize: 12 }}>+234 904 491 9574</span>
              </span>
            </div>
            {[
              ["https://wa.me/2349044919574", "💬", "#25D366", "WhatsApp", "Chat with support"],
              ["https://t.me/+2349044919574", "✈️", "#229ED9", "Telegram", "Chat with support"],
            ].map(([href, icon, color, label, sub]) => (
              <a key={label} href={href} target="_blank" rel="noopener noreferrer" style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", color: "#fff", textDecoration: "none", borderTop: "1px solid rgba(255,255,255,.18)" }}>
                <span style={{ width: 38, height: 38, borderRadius: "50%", background: color, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>{icon}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 800, fontSize: 14.5 }}>{label}</span>
                  <span style={{ display: "block", color: "#DDD6FE", fontSize: 12 }}>{sub}</span>
                </span>
                <span style={{ color: "#DDD6FE", fontSize: 20, fontWeight: 700 }}>›</span>
              </a>
            ))}
          </div>

          {/* Log out — very bottom of the page, full width (BC.Game layout) */}
          <button onClick={signOut} style={{ width: "100%", boxSizing: "border-box", background: "linear-gradient(90deg,#DC2626,#DB2777)", color: "#fff", border: "1px solid rgba(255,255,255,.4)", padding: "14px 20px", borderRadius: 12, fontWeight: 900, fontSize: 15, cursor: "pointer", marginBottom: 6 }}>
            Log out
          </button>

          {/* Bottom nav */}
          <nav className="bottom-nav" style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "rgba(46,16,101,.97)", borderTop: "1px solid rgba(255,255,255,.3)", display: "flex", justifyContent: "space-around", padding: "8px 4px 12px", zIndex: 50 }}>
            {[
              ["/", "🏠", "Home", false],
              ["/hub", "🎮", "Games", false],
              ["/wallet", "👛", "Wallet", false],
              ["/tournament", "🏆", "Ranks", false],
              ["/profile", "👤", "Profile", true],
            ].map(([href, icon, label, active]) => (
              <a key={label as string} href={href as string} style={{ textDecoration: "none", textAlign: "center", color: active ? "#FBBF24" : "#C4B5FD", fontSize: 11, fontWeight: 800, minWidth: 56 }}>
                <div style={{ fontSize: 21 }}>{icon}</div>{label}
              </a>
            ))}
          </nav>
        </div>
      )}
    </main>
  );
}
