"use client";

import { useCallback, useEffect, useState } from "react";

// Part 20 — Daily streaks & missions card.
// All state comes from GET /api/rewards and all claims go through
// POST /api/rewards/claim with the signed-in user's Bearer token
// (localStorage "blaze_token", the same session every Blaze page uses).
// The component never computes rewards itself — it renders what the
// server says and posts claim intents only. Signed-out visitors see a
// sign-in prompt instead. Mounted by the lobby (Part 2) and wallet
// (Part 3) with a plain <DailyRewards />.

type Mission = {
  id: string;
  label: string;
  description: string;
  progress: number;
  target: number;
  unit: string;
  complete: boolean;
  claimed: boolean;
  reward: number;
};

type Challenge = {
  game: string;
  label: string;
  target: number;
  best: number;
  complete: boolean;
  claimed: boolean;
  reward: number;
};

type RewardsState = {
  date: string;
  daily: {
    streak: number;
    streakDay: number;
    todayBonus: number;
    claimedToday: boolean;
    claimedAmount: number | null;
    table: number[];
  };
  challenge?: Challenge;
  missions: Mission[];
};

const MISSION_ICONS: Record<string, string> = {
  play5: "🎮",
  play3games: "🕹️",
  score2000: "🎯",
};

export default function DailyRewards() {
  const [state, setState] = useState<RewardsState | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const token = typeof window !== "undefined" ? localStorage.getItem("blaze_token") ?? "" : "";
    if (!token) { setSignedOut(true); return; }
    setLoadError(null);
    try {
      const r = await fetch("/api/rewards", {
        cache: "no-store",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (r.status === 401) { setSignedOut(true); return; }
      const d = await r.json().catch(() => null);
      if (r.ok && d && d.daily && Array.isArray(d.missions)) {
        setState(d as RewardsState);
      } else {
        // Never sit on "Loading…" forever: surface what the server said
        // (e.g. a suspended account) or a plain failure, with a way back.
        setLoadError(typeof d?.error === "string" ? d.error : "Couldn't load your rewards.");
      }
    } catch {
      setLoadError("Couldn't load your rewards — check your connection.");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function claim(body: { type: string; id?: string }, key: string) {
    const token = localStorage.getItem("blaze_token") ?? "";
    if (!token) { setSignedOut(true); return; }
    setBusy(key);
    setNote(null);
    try {
      const r = await fetch("/api/rewards/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.state) {
        setState(d.state as RewardsState);
        setNote(`+${d.tokensAwarded} tokens added! They convert to points automatically.`);
      } else {
        setNote(d.error ?? "Could not claim — try again.");
        load();
      }
    } catch {
      setNote("Could not claim — check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  const cardStyle: React.CSSProperties = {
    borderRadius: 20, padding: "18px 18px 14px", color: "#fff",
    background: "linear-gradient(135deg,#7c2d12 0%,#b91c1c 45%,#ea580c 100%)",
    boxShadow: "0 10px 28px rgba(185,28,28,.35)", margin: "14px 0",
    fontFamily: "inherit",
  };

  if (signedOut) {
    return (
      <div style={cardStyle}>
        <div style={{ fontSize: 19, fontWeight: 800 }}>🔥 Daily streaks & missions</div>
        <p style={{ margin: "8px 0 12px", fontSize: 13.5, lineHeight: 1.5, color: "#FED7AA" }}>
          Sign in to build your daily streak and earn bonus tokens from today&apos;s missions.
        </p>
        <a href="/account" style={{
          display: "inline-block", background: "#fff", color: "#B91C1C", fontWeight: 800,
          fontSize: 14, padding: "11px 20px", borderRadius: 999, textDecoration: "none",
        }}>Sign in to play</a>
      </div>
    );
  }

  if (!state && loadError) {
    return (
      <div style={cardStyle}>
        <div style={{ fontSize: 19, fontWeight: 800 }}>🔥 Daily streaks & missions</div>
        <p style={{ margin: "8px 0 12px", fontSize: 13.5, lineHeight: 1.5, color: "#FED7AA" }}>{loadError}</p>
        <button
          onClick={load}
          style={{
            background: "#fff", color: "#B91C1C", border: "none", cursor: "pointer",
            fontWeight: 800, fontSize: 14, padding: "11px 20px", borderRadius: 999, minHeight: 40,
          }}
        >Tap to retry</button>
      </div>
    );
  }

  if (!state) {
    return (
      <div style={cardStyle} aria-label="Daily rewards loading">
        <div style={{ fontSize: 19, fontWeight: 800 }}>🔥 Daily streaks & missions</div>
        <p style={{ margin: "8px 0 4px", fontSize: 13.5, color: "#FED7AA" }}>Loading your streak…</p>
      </div>
    );
  }

  const { daily, missions } = state;
  // Position of today's bonus inside the repeating 7-day cycle (0-based).
  const cycleToday = (daily.streakDay - 1) % 7;
  const pips = daily.table.slice(0, 7);
  const allDone = daily.claimedToday
    && missions.every((m) => m.claimed)
    && (!state.challenge || state.challenge.claimed);

  return (
    <div style={cardStyle}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontSize: 19, fontWeight: 800 }}>🔥 Daily streak</div>
        <div style={{
          background: "rgba(255,255,255,.18)", border: "1px solid rgba(255,255,255,.35)",
          padding: "5px 12px", borderRadius: 999, fontSize: 13, fontWeight: 800,
        }}>
          {daily.streak > 0 ? `${daily.streak}-day streak` : "Start your streak today"}
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, margin: "14px 0 6px" }}>
        {pips.map((amt, i) => {
          const done = i < cycleToday || (daily.claimedToday && i === cycleToday);
          const isToday = i === cycleToday;
          return (
            <div key={i} style={{
              flex: 1, textAlign: "center", borderRadius: 12, padding: "8px 2px 6px",
              background: done ? "#F59E0B" : isToday ? "#fff" : "rgba(255,255,255,.14)",
              color: done ? "#fff" : isToday ? "#B91C1C" : "#FED7AA",
              border: isToday && !done ? "2px solid #FDE68A" : "2px solid transparent",
              fontWeight: 800,
            }}>
              <div style={{ fontSize: 15 }}>{done ? "✓" : `+${amt}`}</div>
              <div style={{ fontSize: 10, fontWeight: 700, opacity: 0.85 }}>Day {i + 1}</div>
            </div>
          );
        })}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
        {daily.claimedToday ? (
          <span style={{ fontSize: 14, fontWeight: 800, color: "#FDE68A" }}>
            ✓ Today&apos;s bonus claimed{daily.claimedAmount ? ` — +${daily.claimedAmount} tokens` : ""}. Come back tomorrow!
          </span>
        ) : (
          <>
            <button
              onClick={() => claim({ type: "daily" }, "daily")}
              disabled={busy !== null}
              style={{
                background: "#fff", color: "#B91C1C", border: "none", cursor: busy ? "wait" : "pointer",
                fontWeight: 800, fontSize: 14.5, padding: "10px 20px", borderRadius: 999, minHeight: 44,
                boxShadow: "0 4px 14px rgba(0,0,0,.25)", opacity: busy && busy !== "daily" ? 0.6 : 1,
              }}
            >
              {busy === "daily" ? "Claiming…" : `Claim +${daily.todayBonus} tokens`}
            </button>
            <span style={{ fontSize: 12.5, color: "#FED7AA", fontWeight: 600 }}>
              Day {daily.streakDay} bonus{daily.streakDay > 7 ? " (the 7-day table repeats weekly)" : ""} — claim every day to keep the streak alive.
            </span>
          </>
        )}
      </div>

      <div style={{ marginTop: 16, borderTop: "1px solid rgba(255,255,255,.25)", paddingTop: 12 }}>
        <div style={{ fontSize: 15.5, fontWeight: 800, marginBottom: 8 }}>⭐ Today&apos;s missions</div>
        {state.challenge && (() => {
          const c = state.challenge;
          const pct = Math.max(0, Math.min(100, Math.round((c.best / c.target) * 100)));
          return (
            <div style={{
              display: "flex", alignItems: "center", gap: 12, borderRadius: 14, padding: "12px", flexWrap: "wrap",
              marginBottom: 10, background: "linear-gradient(90deg,#F59E0B,#EF4444)",
              border: "2px solid #FDE68A", boxShadow: "0 6px 18px rgba(0,0,0,.3)",
            }}>
              <div style={{ fontSize: 26, lineHeight: 1 }}>⭐</div>
              <div style={{ flex: 1, minWidth: 140 }}>
                <div style={{ fontSize: 14.5, fontWeight: 800 }}>
                  Today&apos;s challenge — score {c.target.toLocaleString()}+ on {c.label} <span style={{ color: "#FEF3C7" }}>· +{c.reward} tokens</span>
                </div>
                <div style={{ height: 7, borderRadius: 99, background: "rgba(0,0,0,.3)", margin: "6px 0 4px", overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${pct}%`, background: "#fff", borderRadius: 99 }} />
                </div>
                <div style={{ fontSize: 11.5, color: "#FEF3C7", fontWeight: 700 }}>
                  Best today: {c.best.toLocaleString()} / {c.target.toLocaleString()}
                </div>
              </div>
              {c.claimed ? (
                <span style={{ fontSize: 13, fontWeight: 800, color: "#FEF3C7", whiteSpace: "nowrap" }}>✓ Claimed</span>
              ) : c.complete ? (
                <button
                  onClick={() => claim({ type: "mission", id: "challenge" }, "challenge")}
                  disabled={busy !== null}
                  style={{
                    background: "#fff", color: "#B91C1C", border: "none", cursor: busy ? "wait" : "pointer",
                    fontWeight: 800, fontSize: 13.5, padding: "11px 18px", borderRadius: 999, whiteSpace: "nowrap", minHeight: 40,
                    boxShadow: "0 3px 10px rgba(0,0,0,.25)",
                  }}
                >
                  {busy === "challenge" ? "Claiming…" : "Claim"}
                </button>
              ) : null}
            </div>
          );
        })()}
        {missions.map((m) => {
          const pct = Math.max(0, Math.min(100, Math.round((m.progress / m.target) * 100)));
          const progressText = m.unit === "score"
            ? `Best score today: ${m.progress.toLocaleString()} / ${m.target.toLocaleString()}`
            : `${m.progress} / ${m.target}`;
          return (
            <div key={m.id} style={{
              display: "flex", alignItems: "center", gap: 12, background: "rgba(0,0,0,.22)", flexWrap: "wrap",
              borderRadius: 14, padding: "10px 12px", marginBottom: 8,
            }}>
              <div style={{ fontSize: 24, lineHeight: 1 }}>{MISSION_ICONS[m.id] ?? "⭐"}</div>
              <div style={{ flex: 1, minWidth: 140 }}>
                <div style={{ fontSize: 14, fontWeight: 800 }}>{m.label} <span style={{ color: "#FDE68A" }}>· +{m.reward} tokens</span></div>
                <div style={{ height: 7, borderRadius: 99, background: "rgba(255,255,255,.25)", margin: "6px 0 4px", overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${pct}%`, background: "linear-gradient(90deg,#F59E0B,#FDE68A)", borderRadius: 99 }} />
                </div>
                <div style={{ fontSize: 11.5, color: "#FED7AA", fontWeight: 600 }}>{progressText}</div>
              </div>
              {m.claimed ? (
                <span style={{ fontSize: 13, fontWeight: 800, color: "#FDE68A", whiteSpace: "nowrap" }}>✓ Claimed</span>
              ) : m.complete ? (
                <button
                  onClick={() => claim({ type: "mission", id: m.id }, m.id)}
                  disabled={busy !== null}
                  style={{
                    background: "#F59E0B", color: "#fff", border: "none", cursor: busy ? "wait" : "pointer",
                    fontWeight: 800, fontSize: 13.5, padding: "11px 18px", borderRadius: 999, whiteSpace: "nowrap", minHeight: 40,
                    boxShadow: "0 3px 10px rgba(0,0,0,.25)",
                  }}
                >
                  {busy === m.id ? "Claiming…" : "Claim"}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {missions.length === 0 && (
        <div style={{ fontSize: 13, color: "#FED7AA", fontWeight: 600, marginBottom: 8 }}>
          No missions today — check back tomorrow.
        </div>
      )}

      {allDone && (
        <div style={{
          marginTop: 10, background: "rgba(245,158,11,.22)", border: "1px solid rgba(253,230,138,.6)",
          borderRadius: 12, padding: "10px 12px", fontSize: 13.5, fontWeight: 800, color: "#FDE68A",
        }}>
          🎉 Everything claimed for today — streak, challenge and missions all done. See you tomorrow!
        </div>
      )}

      {note && (
        <div style={{ marginTop: 6, fontSize: 13, fontWeight: 700, color: "#FDE68A" }}>{note}</div>
      )}
      <div style={{ marginTop: 8, fontSize: 11, color: "rgba(255,255,255,.65)", fontWeight: 600 }}>
        Missions reset every day. Tokens convert to points automatically once approved.
      </div>
    </div>
  );
}
